import { spawn } from 'node:child_process';
import { buildFfmpegArgs } from './ffmpegArgs.js';
import { tail } from './util.js';

// Only the last few stderr lines are ever shown (the failure tail), so keep the
// capture bounded instead of letting a long encode's stderr grow without limit.
const MAX_STDERR_CHARS = 8192;

// An encode should take at most a small multiple of the source's play time;
// beyond that the child is stuck (e.g. a stalled NAS read) and would block the
// whole queue. Used when the duration is unknown and no multiple can be derived.
const UNKNOWN_DURATION_TIMEOUT_MS = 6 * 60 * 60 * 1000; // 6 hours

// Node's setTimeout caps delays at 2^31-1 ms (~24.8 days) and silently clamps
// anything larger to 1 ms, killing the child instantly. Clamp to the max.
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Output path for a converted file: original name + ".265.mp4".
 * e.g. movie.mp4 -> movie.mp4.265.mp4
 */
export function outputPathFor(input) {
  return `${input}.265.mp4`;
}

/**
 * Convert a video to 720p H.265 using the attribute-driven command builder.
 * Reports progress as a 0..1 fraction via onProgress. When the source duration
 * is unknown (durationMs 0) no fraction is possible, so onIndeterminate is
 * called instead as media time advances. Resolves on exit 0, rejects otherwise.
 */
export async function convertTo720p(input, output, {
  ffmpegPath = 'ffmpeg',
  analysis,
  encoder = 'libx265',
  targetHeight = 720,
  lookahead = 48,
  spawn: spawnFn = spawn,
  onProgress = () => {},
  onIndeterminate = () => {},
  onChild = () => {},
  onCommand = () => {},
  timeoutMs: timeoutOverride,
} = {}) {
  const args = [
    '-y',
    ...buildFfmpegArgs({ analysis, input, output, encoder, targetHeight, lookahead }),
    '-progress', 'pipe:1',
    '-nostats',
  ];
  // Report the full command (for --debug) before spawning. Quote each token so
  // the printed line can be copied and re-run when paths contain spaces.
  onCommand([ffmpegPath, ...args].map(shellQuote).join(' '));

  // ffmpeg out_time_ms is in microseconds; durationMs is in milliseconds.
  const totalUs = (analysis?.durationMs ?? 0) * 1000;
  // Give the encode 3x the source's play time (durationMs is milliseconds, the
  // unit setTimeout wants); fall back to a fixed generous cap when the duration
  // is unknown (durationMs 0). Tests can override.
  const durationMs = analysis?.durationMs ?? 0;
  const timeoutMs = Math.min(
    timeoutOverride ?? (durationMs > 0 ? durationMs * 3 : UNKNOWN_DURATION_TIMEOUT_MS),
    MAX_TIMEOUT_MS,
  );
  let lastFraction = 0;
  let lastIndeterminateUs = -1;

  const handleProgressLine = (line) => {
    const match = /^out_time_ms=(\d+)$/.exec(line.trim());
    if (!match) return;
    const us = Number.parseInt(match[1], 10);
    if (!Number.isFinite(us) || us < 0) return;
    if (totalUs <= 0) {
      // Duration unknown: no fraction is possible, but signal activity so the
      // UI can show an indeterminate indicator. Throttle on media-time advance.
      if (us > lastIndeterminateUs) {
        lastIndeterminateUs = us;
        onIndeterminate();
      }
      return;
    }
    const frac = Math.min(1, us / totalUs);
    if (frac > lastFraction) {
      lastFraction = frac;
      onProgress(frac);
    }
  };

  return new Promise((resolve, reject) => {
    const child = spawnFn(ffmpegPath, args);
    onChild(child);
    let stderr = '';
    let buffer = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill?.('SIGKILL');
      reject(new Error(`ffmpeg timed out for ${input} after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) handleProgressLine(line);
    });

    child.stderr.on('data', (d) => {
      stderr += d;
      // Keep only the tail; trim with slack so we do not slice on every chunk.
      if (stderr.length > MAX_STDERR_CHARS * 2) stderr = stderr.slice(-MAX_STDERR_CHARS);
    });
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
      if (buffer.trim()) handleProgressLine(buffer.trim());
      if (code === 0) {
        // Complete the bar only when a real fraction exists; with an unknown
        // duration there is no total, so "1" would be meaningless.
        if (totalUs > 0 && lastFraction < 1) onProgress(1);
        resolve();
      } else {
        reject(new Error(`ffmpeg failed for ${input} (exit ${code}): ${tail(stderr)}`));
      }
    });
  });
}

/**
 * Quote one argv element for display so the printed --debug command can be
 * re-run in a POSIX shell even when it contains spaces or special characters.
 * Wraps in single quotes, escaping an embedded single quote as '\''.
 */
function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}