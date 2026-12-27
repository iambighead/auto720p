import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import {
  queryFreeVramMib,
  scaledDimensions,
  estimateNvencVramMib,
  chooseLookahead,
} from '../src/vram.js';

/** Fake spawn that emits the given stdout lines then closes with `code`. */
function fakeSmiSpawn(stdoutLines, code = 0) {
  return (_cmd, _args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      for (const line of stdoutLines) child.stdout.emit('data', Buffer.from(`${line}\n`));
      child.emit('close', code);
    });
    return child;
  };
}

test('queryFreeVramMib parses a single GPU value', async () => {
  const mib = await queryFreeVramMib({ spawn: fakeSmiSpawn(['713']) });
  assert.equal(mib, 713);
});

test('queryFreeVramMib returns the minimum across multiple GPUs', async () => {
  const mib = await queryFreeVramMib({ spawn: fakeSmiSpawn(['2048', '713', '4096']) });
  assert.equal(mib, 713);
});

test('queryFreeVramMib trims whitespace around values', async () => {
  const mib = await queryFreeVramMib({ spawn: fakeSmiSpawn(['  512  ']) });
  assert.equal(mib, 512);
});

test('queryFreeVramMib returns null on non-zero exit', async () => {
  const mib = await queryFreeVramMib({ spawn: fakeSmiSpawn(['713'], 1) });
  assert.equal(mib, null);
});

test('queryFreeVramMib returns null on spawn error', async () => {
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => child.emit('error', new Error('ENOENT')));
    return child;
  };
  const mib = await queryFreeVramMib({ spawn });
  assert.equal(mib, null);
});

test('queryFreeVramMib returns null when spawn throws synchronously', async () => {
  const spawn = () => { throw new Error('boom'); };
  const mib = await queryFreeVramMib({ spawn });
  assert.equal(mib, null);
});

test('queryFreeVramMib kills the child and returns null when nvidia-smi exceeds the timeout', async () => {
  // A hanging child that never emits close.
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = null;
    child.kill = (signal) => { child.killed = signal ?? 'SIGTERM'; };
    return child;
  };
  // Use a tiny timeout so the test runs fast.
  const mib = await queryFreeVramMib({ spawn, timeoutMs: 50 });
  assert.equal(mib, null, 'timeout resolves null (VRAM unknown)');
});

test('queryFreeVramMib returns null on empty output', async () => {
  const mib = await queryFreeVramMib({ spawn: fakeSmiSpawn([]) });
  assert.equal(mib, null);
});

test('scaledDimensions mirrors the 16-aligned scale filter', () => {
  // The unusual Bourne source: 2546x1082 -> 2544x1080 at target 1080.
  assert.deepEqual(scaledDimensions(2546, 1082, 1080), { width: 2544, height: 1080 });
  // Standard 1080p down to 720 is untouched.
  assert.deepEqual(scaledDimensions(1920, 1080, 720), { width: 1280, height: 720 });
  // 4K down to 1080.
  assert.deepEqual(scaledDimensions(3840, 2160, 1080), { width: 1920, height: 1080 });
});

test('estimateNvencVramMib grows with lookahead and resolution', () => {
  const base = estimateNvencVramMib({ width: 1280, height: 720, lookahead: 48 });
  const lowerLa = estimateNvencVramMib({ width: 1280, height: 720, lookahead: 0 });
  const bigger = estimateNvencVramMib({ width: 2544, height: 1080, lookahead: 48 });
  assert.ok(lowerLa < base, 'less lookahead => less VRAM');
  assert.ok(bigger > base, 'larger frame => more VRAM');
  assert.ok(base >= 250, 'estimate includes the fixed overhead');
});

test('chooseLookahead keeps the default 48 when VRAM is unknown', () => {
  const analysis = { video: { width: 1920, height: 1080 } };
  assert.equal(chooseLookahead({ analysis, targetHeight: 720, freeVramMib: null }), 48);
});

test('chooseLookahead keeps 48 when VRAM is ample', () => {
  const analysis = { video: { width: 1920, height: 1080 } };
  // 8000 MiB free is far more than any level needs.
  assert.equal(chooseLookahead({ analysis, targetHeight: 720, freeVramMib: 8000 }), 48);
});

test('chooseLookahead walks the ladder down as VRAM tightens', () => {
  const analysis = { video: { width: 1920, height: 1080 } };
  // Compute the exact thresholds so the test tracks the implementation.
  const need = (la) => estimateNvencVramMib({ width: 1280, height: 720, lookahead: la });
  // Just enough for lookahead 48 (with 1.5x headroom) => 48.
  assert.equal(
    chooseLookahead({ analysis, targetHeight: 720, freeVramMib: Math.ceil(need(48) * 1.5) }),
    48,
  );
  // Enough only for 24 => 24.
  assert.equal(
    chooseLookahead({ analysis, targetHeight: 720, freeVramMib: Math.ceil(need(24) * 1.5) }),
    24,
  );
  // Enough only for 12 => 12.
  assert.equal(
    chooseLookahead({ analysis, targetHeight: 720, freeVramMib: Math.ceil(need(12) * 1.5) }),
    12,
  );
});

test('chooseLookahead returns 0 when even the smallest level does not fit', () => {
  const analysis = { video: { width: 2546, height: 1082 } };
  // 1 MiB free: nothing fits, best effort is lookahead 0.
  assert.equal(chooseLookahead({ analysis, targetHeight: 1080, freeVramMib: 1 }), 0);
});

test('chooseLookahead falls back to 48 when source dimensions are missing', () => {
  assert.equal(chooseLookahead({ analysis: {}, targetHeight: 720, freeVramMib: 100 }), 48);
  assert.equal(
    chooseLookahead({ analysis: { video: {} }, targetHeight: 720, freeVramMib: 100 }),
    48,
  );
});