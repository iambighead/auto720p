import { spawn } from 'node:child_process';

/**
 * Analyze a video file with ffprobe. Returns structured stream info used by
 * the ffmpeg command builder. spawn is injectable for tests.
 */
export async function analyzeVideo(file, { ffprobePath = 'ffprobe', spawn: spawnFn = spawn } = {}) {
  const args = [
    '-v', 'error',
    '-show_entries',
    'stream=index,codec_type,codec_name,width,height,pix_fmt,channels,sample_rate',
    '-show_entries', 'format=duration',
    '-of', 'json',
    file,
  ];

  const { stdout, stderr, code } = await run(spawnFn, ffprobePath, args);
  if (code !== 0) {
    throw new Error(`ffprobe failed for ${file} (exit ${code}): ${tail(stderr)}`);
  }

  let data;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new Error(`ffprobe returned invalid JSON for ${file}`);
  }

  const streams = data.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video');
  if (!video) {
    throw new Error(`no video stream found in ${file}`);
  }

  const audio = streams
    .filter((s) => s.codec_type === 'audio')
    .map((s) => ({
      codec: s.codec_name,
      channels: s.channels,
      sampleRate: s.sample_rate,
    }));

  const subtitleCount = streams.filter((s) => s.codec_type === 'subtitle').length;
  const otherStreamCount = streams.filter(
    (s) => !['video', 'audio', 'subtitle'].includes(s.codec_type),
  ).length;

  const durationSec = Number.parseFloat(data.format?.duration ?? '0');

  return {
    durationMs: Number.isFinite(durationSec) ? Math.round(durationSec * 1000) : 0,
    video: {
      codec: video.codec_name,
      width: video.width,
      height: video.height,
      pixFmt: video.pix_fmt,
    },
    audio,
    subtitleCount,
    otherStreamCount,
  };
}

function run(spawnFn, cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(cmd, args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ stdout, stderr, code }));
  });
}

function tail(text, lines = 5) {
  const t = String(text).trim();
  if (!t) return '';
  const arr = t.split('\n');
  return arr.slice(-lines).join('\n');
}