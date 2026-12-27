import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { tail } from './util.js';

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
} = {}) {
  const reasons = [];

  const decode = await runDecodeCheck(spawnFn, ffmpegPath, output, onChild);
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

function runDecodeCheck(spawnFn, ffmpegPath, output, onChild) {
  return new Promise((resolve) => {
    const child = spawnFn(ffmpegPath, ['-v', 'error', '-i', output, '-f', 'null', '-']);
    onChild(child);
    let stderr = '';
    child.stdout?.resume?.();
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => resolve(`decode check could not run: ${err.message}`));
    child.on('close', (code) => {
      const err = stderr.trim();
      if (code !== 0) resolve(`decode check failed (exit ${code}): ${tail(err, 3)}`);
      else if (err) resolve(`decode check reported errors: ${tail(err, 3)}`);
      else resolve(null);
    });
  });
}