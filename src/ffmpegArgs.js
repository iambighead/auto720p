/**
 * Pure builder: turns a probe Analysis into a full ffmpeg argv.
 * No command is hardcoded — switches are chosen from the analyzed attributes.
 *
 * Decision rules (docs/designs.md §6.5.2):
 * - lanczos scale filter to the target height (720 by default), width rounded
 *   to the nearest multiple of 16 so NVENC never rejects odd dimensions,
 *   frame rate capped at 30fps
 * - video bitrate targeted at the source bitrate (when known)
 * - hevc_nvenc option block vs libx265 option block depending on encoder
 * - audio: copy when source is already mp3, else transcode to mp3 192k
 * - map first video + all audio streams, drop subtitles/data (-sn)
 * - always +faststart, mp4 muxer
 */
const FPS_CAP = 30;

export function buildFfmpegArgs({ analysis, input, output, encoder, targetHeight = 720, lookahead = 48 }) {
  const video = analysis.video ?? {};
  // Cap the frame rate at 30fps. Only resample when the source is faster than
  // the cap (or its rate is unknown, so the cap can be enforced); sources at
  // or below 30fps pass through untouched rather than being upsampled.
  // Width is rounded to the nearest multiple of 16 (floor(x/16+0.5)*16):
  // NVENC HEVC rejects scaled widths that are not 16-aligned (e.g. an unusual
  // 2546x1082 source scales to 2542, which fails with EINVAL). Standard
  // resolutions are already 16-aligned, so this is a no-op for them.
  const scaleFilter = `scale=w='floor(iw*${targetHeight}/ih/16+0.5)*16':h=${targetHeight}:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp`;
  const frameRate = video.frameRate;
  const needsFpsCap = frameRate == null || frameRate > FPS_CAP;
  const vf = needsFpsCap
    ? `${scaleFilter},fps=fps=${FPS_CAP}:round=near`
    : scaleFilter;

  const args = [
    '-nostdin',
    '-i', input,
    '-vf',
    vf,
  ];

  // Target a video bitrate similar to the source when the probe found one.
  const sourceBitRate = Number.isFinite(video.bitRate) && video.bitRate > 0
    ? Math.round(video.bitRate)
    : null;

  if (encoder === 'hevc_nvenc') {
    args.push(
      '-pix_fmt', 'nv12',
      '-rc', 'vbr',
      '-c:v', 'hevc_nvenc',
      '-preset', 'p7',
      '-cq', '23',
      '-qmin', '22',
      '-qmax', '30',
      // Target the source bitrate so the output stays close to it; fall back
      // to 0 (quality-only VBR) when the probe could not determine one.
      '-b:v', sourceBitRate !== null ? String(sourceBitRate) : '0',
      '-rc-lookahead', String(lookahead),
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
    );
    if (sourceBitRate !== null) {
      // Target the source bitrate (ABR) so the output stays close to it.
      args.push('-b:v', String(sourceBitRate));
    } else {
      // No source bitrate known: fall back to constant-rate-factor quality.
      args.push('-crf', '23');
    }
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