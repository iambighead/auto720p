/**
 * Pure builder: turns a probe Analysis into a full ffmpeg argv.
 * No command is hardcoded — switches are chosen from the analyzed attributes.
 *
 * Decision rules (docs/designs.md §6.5.2):
 * - lanczos scale filter to height 720 (even width)
 * - hevc_nvenc option block vs libx265 option block depending on encoder
 * - audio: copy when source is already mp3, else transcode to mp3 192k
 * - map video + first audio only, drop subtitles/data (-sn)
 * - always +faststart, mp4 muxer
 */
export function buildFfmpegArgs({ analysis, input, output, encoder }) {
  const args = [
    '-nostdin',
    '-i', input,
    '-vf',
    'scale=-2:720:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp',
  ];

  if (encoder === 'hevc_nvenc') {
    args.push(
      '-pix_fmt', 'nv12',
      '-rc', 'vbr',
      '-c:v', 'hevc_nvenc',
      '-preset', 'p7',
      '-cq', '23',
      '-qmin', '22',
      '-qmax', '30',
      '-b:v', '0',
      '-rc-lookahead', '48',
      '-temporal-aq', '1',
      '-spatial-aq', '1',
      '-multipass', 'fullres',
    );
  } else {
    args.push(
      '-pix_fmt', 'yuv420p',
      '-c:v', 'libx265',
      '-tag:v', 'hvc1',
      '-preset', 'medium',
      '-crf', '23',
    );
  }

  // Audio: copy when source audio is already mp3, otherwise transcode.
  const audioCodecs = (analysis.audio ?? []).map((a) => a.codec);
  const allMp3 = audioCodecs.length > 0 && audioCodecs.every((c) => c === 'mp3');
  if (allMp3) {
    args.push('-c:a', 'copy');
  } else {
    args.push('-c:a', 'libmp3lame', '-b:a', '192k');
  }

  args.push(
    '-map', '0:v:0',
    '-map', '0:a?',
    '-sn',
    '-movflags', '+faststart',
    '-f', 'mp4',
    output,
  );

  return args;
}

/**
 * Detect the best available HEVC encoder. Runs `ffmpeg -encoders` once.
 * Returns 'hevc_nvenc' when listed, else 'libx265'.
 */
export async function detectEncoder({ ffmpegPath = 'ffmpeg', spawn: spawnFn } = {}) {
  const { spawn } = await import('node:child_process');
  const run = spawnFn ?? spawn;
  return new Promise((resolve) => {
    const child = run(ffmpegPath, ['-hide_banner', '-encoders']);
    let out = '';
    child.stdout?.on('data', (d) => { out += d; });
    child.on('error', () => resolve('libx265'));
    child.on('close', () => {
      resolve(out.includes('hevc_nvenc') ? 'hevc_nvenc' : 'libx265');
    });
  });
}