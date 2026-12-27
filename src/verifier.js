import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { tail } from './util.js';

// Fallback decode-check budget when the source duration is unknown.
const UNKNOWN_DURATION_TIMEOUT_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Verify a converted output file:
 *  1. integrity/playability — full decode with ffmpeg, no errors allowed
 *  2. size — output must be smaller than the original. Skipped when
 *     requireSmaller is false (e.g. --keep, where originals are retained
 *     regardless of the output size).
 * Returns { ok, reasons }. spawn and stat are injectable for tests.
 * `onChild` receives the decode child as soon as it is spawned so the caller
 * can track it (e.g. to kill it on an interrupting signal instead of leaving
 * it orphaned).
 */
export async function verifyOutput(input, output, {
  ffmpegPath = 'ffmpeg',
  spawn: spawnFn = spawn,
  stat = fs.stat,
  requireSmaller = true,
  onChild = () => {},
  durationMs = 0,
  timeoutMs: timeoutOverride,
} = {}) {
  const reasons = [];

  const decode = await runDecodeCheck(spawnFn, ffmpegPath, output, onChild, durationMs, timeoutOverride);
  if (decode !== null) reasons.push(decode);

  if (requireSmaller) {
    try {
      const [inStat, outStat] = await Promise.all([stat(input), stat(output)]);
      if (outStat.size >= inStat.size) {
        reasons.push(`output is not smaller than original (${outStat.size} >= ${inStat.size} bytes)`);
      }
    } catch (err) {
      reasons.push(`cannot stat files: ${err.message}`);
    }
  }

  return { ok: reasons.length === 0, reasons };
}

function runDecodeCheck(spawnFn, ffmpegPath, output, onChild, durationMs, timeoutOverride) {
  return new Promise((resolve) => {
    const child = spawnFn(ffmpegPath, ['-v', 'error', '-i', output, '-f', 'null', '-']);
    onChild(child);
    let stderr = '';
    let settled = false;
    // The decode check is a full pass over the video, so give it the same
    // budget as the encode (3x play time); fall back to a fixed cap when the
    // duration is unknown. Tests can override.
    const timeoutMs = timeoutOverride ?? (durationMs > 0 ? durationMs * 3 : UNKNOWN_DURATION_TIMEOUT_MS);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill?.('SIGKILL');
      resolve(`decode check timed out after ${Math.round(timeoutMs / 1000)}s`);
    }, timeoutMs);
    child.stdout?.resume?.();
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(`decode check could not run: ${err.message}`);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const err = stderr.trim();
      if (code !== 0) resolve(`decode check failed (exit ${code}): ${tail(err, 3)}`);
      else if (err) resolve(`decode check reported errors: ${tail(err, 3)}`);
      else resolve(null);
    });
  });
}