import { spawn } from 'node:child_process';

/**
 * Analyze a video file with ffprobe. Returns structured stream info used by
 * the ffmpeg command builder. spawn is injectable for tests.
 */
export async function analyzeVideo(file, { ffprobePath = 'ffprobe', spawn: spawnFn = spawn } = {}) {
  const args = [
    '-v', 'error',
    '-show_entries',
    'stream=index,codec_type,codec_name,width,height,pix_fmt,bit_rate,avg_frame_rate,channels,sample_rate',
    '-show_entries', 'format=duration,bit_rate,size',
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

  // Source video bitrate (bits/s): prefer the video stream, fall back to the
  // container's overall bitrate. Used to target a similar output bitrate.
  const streamBitRate = Number.parseInt(video.bit_rate, 10);
  const formatBitRate = Number.parseInt(data.format?.bit_rate, 10);
  const videoBitRate = Number.isFinite(streamBitRate) && streamBitRate > 0
    ? streamBitRate
    : (Number.isFinite(formatBitRate) && formatBitRate > 0 ? formatBitRate : null);

  // Container size in bytes (== file size for MP4); used for display only.
  const sizeBytes = Number.parseInt(data.format?.size, 10);

  return {
    durationMs: Number.isFinite(durationSec) ? Math.round(durationSec * 1000) : 0,
    sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : null,
    video: {
      codec: video.codec_name,
      width: video.width,
      height: video.height,
      pixFmt: video.pix_fmt,
      bitRate: videoBitRate,
      frameRate: parseRate(video.avg_frame_rate),
    },
    audio,
    subtitleCount,
    otherStreamCount,
  };
}

/**
 * Parse an ffprobe rate string like "30000/1001" or "25/1" into a number.
 * Returns null for missing/zero/"N/A" rates.
 */
function parseRate(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d+)\/(\d+)$/.exec(value.trim());
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  const den = Number.parseInt(match[2], 10);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  const rate = num / den;
  return rate > 0 ? rate : null;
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