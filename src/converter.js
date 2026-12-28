import { spawn } from 'node:child_process';
import { buildFfmpegArgs, needsMkvContainer } from './ffmpegArgs.js';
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

// A healthy encode emits progress lines continuously (ffmpeg's -progress fires
// every ~500 ms). A corrupt input can make ffmpeg spin in a decode-error loop
// that never emits a single line, which would otherwise burn the whole 3x
// play-time budget. If no progress line arrives within this window the child is
// considered stalled and killed. Generous enough for slow NAS reads and heavy
// encodes, which still emit lines; only a truly silent child trips it.
const STALL_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Output path for a converted file: original name + ".265.mp4", or
 * ".265.mkv" when the output must use an MKV container (MKV source, or
 * bitmap subtitles MP4 cannot hold — see needsMkvContainer).
 * e.g. movie.mp4 -> movie.mp4.265.mp4
 */
export function outputPathFor(input, analysis) {
  return `${input}.265.${needsMkvContainer(analysis, input) ? 'mkv' : 'mp4'}`;
}

/**
 * Convert a video to 720p H.265 using the attribute-driven command builder.
 * Reports progress as a 0..1 fraction via onProgress. When the source duration
 * is unknown (durationMs 0) no fraction is possible, so onIndeterminate is
 * called instead as media time advances. onStarted fires once right after the
 * child spawns (before any progress can arrive) so the UI can draw the job line
 * immediately. Resolves on exit 0, rejects otherwise.
 *
 * Two budgets bound the child: an overall 3x play-time cap (timeoutMs) and a
 * no-progress stall watchdog (stallTimeoutMs, default 5 min) that kills a child
 * which emits no progress line at all — e.g. a corrupt input that makes ffmpeg
 * spin in a decode-error loop.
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
  onStarted = () => {},
  onCommand = () => {},
  timeoutMs: timeoutOverride,
  stallTimeoutMs: stallOverride,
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
  // Assigned inside the promise to the stall-watchdog reset; called on every
  // parsed progress line so a live encode never trips the watchdog.
  let resetStall = () => {};

  const handleProgressLine = (line) => {
    const match = /^out_time_ms=(\d+)$/.exec(line.trim());
    if (!match) return;
    const us = Number.parseInt(match[1], 10);
    if (!Number.isFinite(us) || us < 0) return;
    resetStall();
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
    // The job line is drawn here (before any progress can arrive) so a child
    // that never emits progress still shows its filename instead of a blank line.
    onStarted();
    let stderr = '';
    let buffer = '';
    let settled = false;
    // Two independent budgets, each clearing the other when it fires:
    //  - timer: the overall 3x play-time cap.
    //  - stallTimer: the no-progress watchdog. A corrupt input can make ffmpeg
    //    spin in a decode-error loop that never emits a progress line, which
    //    would otherwise burn the whole 3x budget. Reset on every progress line.
    const stallMs = Math.min(stallOverride ?? STALL_TIMEOUT_MS, MAX_TIMEOUT_MS);
    let timer = null;
    let stallTimer = null;
    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill?.('SIGKILL');
        reject(new Error(`ffmpeg stalled for ${input} (no progress for ${Math.round(stallMs / 1000)}s)`));
      }, stallMs);
    };
    resetStall = () => { if (!settled) armStall(); };
    armStall();
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimeout(stallTimer);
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
      clearTimeout(stallTimer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(stallTimer);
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