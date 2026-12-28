import { spawn } from 'node:child_process';
import { tail } from './util.js';

/**
 * Analyze a video file with ffprobe. Returns structured stream info used by
 * the ffmpeg command builder. spawn is injectable for tests.
 */
export async function analyzeVideo(file, {
  ffprobePath = 'ffprobe',
  spawn: spawnFn = spawn,
  timeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  const args = [
    '-v', 'error',
    '-show_entries',
    'stream=codec_type,codec_name,width,height,bit_rate,avg_frame_rate',
    '-show_entries', 'format=duration,bit_rate,size',
    '-of', 'json',
    file,
  ];

  const { stdout, stderr, code } = await run(spawnFn, ffprobePath, args, { timeoutMs, file });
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
    .map((s) => ({ codec: s.codec_name }));

  // Subtitle streams are preserved in the output (see ffmpegArgs.js): the
  // codec decides whether they can stay in MP4 (text) or force an MKV
  // container (bitmap, e.g. PGS).
  const subtitles = streams
    .filter((s) => s.codec_type === 'subtitle')
    .map((s) => ({ codec: s.codec_name }));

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
      width: video.width,
      height: video.height,
      bitRate: videoBitRate,
      frameRate: parseRate(video.avg_frame_rate),
    },
    audio,
    subtitles,
  };
}

/**
 * Count the subtitle streams in a file with ffprobe. Returns the count, or
 * null when ffprobe could not run, failed, or returned invalid JSON — the
 * caller decides how to treat an unverifiable count. Never rejects.
 */
export async function countSubtitleStreams(file, {
  ffprobePath = 'ffprobe',
  spawn: spawnFn = spawn,
  timeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  const args = [
    '-v', 'error',
    '-show_entries', 'stream=codec_type',
    '-of', 'json',
    file,
  ];
  try {
    const { stdout, code } = await run(spawnFn, ffprobePath, args, { timeoutMs, file });
    if (code !== 0) return null;
    const data = JSON.parse(stdout);
    return (data.streams ?? []).filter((s) => s.codec_type === 'subtitle').length;
  } catch {
    return null;
  }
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

// A metadata query should finish in well under a minute; a hung ffprobe (e.g.
// on a corrupt or network-stalled file) would otherwise block the whole queue.
const PROBE_TIMEOUT_MS = 60_000;

function run(spawnFn, cmd, args, { timeoutMs, file }) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(cmd, args);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill?.('SIGKILL');
      reject(new Error(`ffprobe timed out after ${Math.round(timeoutMs / 1000)}s for ${file}`));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
}