import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { tail } from './util.js';
import { countSubtitleStreams } from './probe.js';

// Fallback decode-check budget when the source duration is unknown.
const UNKNOWN_DURATION_TIMEOUT_MS = 6 * 60 * 60 * 1000; // 6 hours

// Node's setTimeout caps delays at 2^31-1 ms (~24.8 days) and silently clamps
// anything larger to 1 ms, failing the check instantly. Clamp to the max.
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Verify a converted output file:
 *  1. integrity/playability — full decode with ffmpeg, no errors allowed
 *  2. subtitle preservation — the output must carry exactly as many subtitle
 *     streams as the source had (expectedSubtitles); a mismatch means a
 *     stream was lost. Skipped when expectedSubtitles is null.
 *  3. size — output must be smaller than the original. Skipped when
 *     requireSmaller is false (the default keep mode, where originals are
 *     retained regardless of the output size; only --remove deletes them).
 * Returns { ok, reasons }. spawn and stat are injectable for tests.
 * `onChild` receives the decode child as soon as it is spawned so the caller
 * can track it (e.g. to kill it on an interrupting signal instead of leaving
 * it orphaned).
 */
export async function verifyOutput(input, output, {
  ffmpegPath = 'ffmpeg',
  ffprobePath = 'ffprobe',
  spawn: spawnFn = spawn,
  stat = fs.stat,
  requireSmaller = true,
  expectedSubtitles = null,
  onChild = () => {},
  durationMs = 0,
  timeoutMs: timeoutOverride,
} = {}) {
  const reasons = [];

  const decode = await runDecodeCheck(spawnFn, ffmpegPath, output, onChild, durationMs, timeoutOverride);
  if (decode !== null) reasons.push(decode);

  // The builder maps every subtitle stream of the source, so the output must
  // have exactly the same count. An unverifiable count (ffprobe failed) also
  // fails the job: the original is only deleted when preservation is proven.
  if (expectedSubtitles !== null) {
    const count = await countSubtitleStreams(output, { ffprobePath, spawn: spawnFn });
    if (count === null) {
      reasons.push('subtitle count could not be verified (ffprobe failed on the output)');
    } else if (count !== expectedSubtitles) {
      reasons.push(`output has ${count} subtitle stream(s), expected ${expectedSubtitles}`);
    }
  }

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
    let child;
    try {
      child = spawnFn(ffmpegPath, ['-v', 'error', '-i', output, '-f', 'null', '-']);
    } catch (err) {
      // A synchronous spawn throw (e.g. invalid args) must not reject: this
      // function always resolves, matching the async 'error' path below.
      resolve(`decode check could not run: ${err.message}`);
      return;
    }
    onChild(child);
    let stderr = '';
    let settled = false;
    // The decode check is a full pass over the video, so give it the source's
    // play time as its budget (per spec); fall back to a fixed cap when the
    // duration is unknown. Tests can override.
    const timeoutMs = Math.min(
      timeoutOverride ?? (durationMs > 0 ? durationMs : UNKNOWN_DURATION_TIMEOUT_MS),
      MAX_TIMEOUT_MS,
    );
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