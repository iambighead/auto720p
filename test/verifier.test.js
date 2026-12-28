import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { verifyOutput } from '../src/verifier.js';
import { createFakeSpawn } from './helpers/fake-spawn.js';

const statFactory = (inSize, outSize) => async (p) => {
  if (p === 'in.mp4') return { size: inSize };
  if (p === 'out.mp4') return { size: outSize };
  throw new Error(`ENOENT: ${p}`);
};

test('verifyOutput ok when decode clean and output smaller', async () => {
  const spawn = createFakeSpawn({ code: 0, stderr: '' });
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
  });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.reasons, []);
});

test('verifyOutput not ok when decode reports errors', async () => {
  const spawn = createFakeSpawn({ code: 0, stderr: 'moov atom not found' });
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some((r) => /decode check reported errors/.test(r)));
});

test('verifyOutput not ok when decode exits non-zero', async () => {
  const spawn = createFakeSpawn({ code: 1, stderr: 'Invalid data' });
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some((r) => /decode check failed/.test(r)));
});

test('verifyOutput resolves (never rejects) when spawn throws synchronously', async () => {
  // A synchronous spawn throw must resolve with a reason, not reject, so the
  // caller always gets a verdict instead of an exception.
  const spawn = () => { throw new Error('spawn EACCES'); };
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some((r) => /decode check could not run: spawn EACCES/.test(r)));
});

test('verifyOutput not ok when output not smaller', async () => {
  const spawn = createFakeSpawn({ code: 0, stderr: '' });
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(500, 1000),
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some((r) => /not smaller/.test(r)));
});

test('verifyOutput skips the size check when requireSmaller is false', async () => {
  const spawn = createFakeSpawn({ code: 0, stderr: '' });
  // Output is larger, but the size check is disabled (the default keep mode;
  // only --remove enforces it).
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(500, 1000),
    requireSmaller: false,
  });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.reasons, []);
});

test('verifyOutput still fails on decode errors when requireSmaller is false', async () => {
  const spawn = createFakeSpawn({ code: 0, stderr: 'corrupt' });
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(500, 1000),
    requireSmaller: false,
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some((r) => /decode check reported errors/.test(r)));
});

test('verifyOutput reports both reasons when both fail', async () => {
  const spawn = createFakeSpawn({ code: 0, stderr: 'corrupt' });
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(100, 200),
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reasons.length, 2);
});

test('verifyOutput runs decode check with correct argv', async () => {
  const spawn = createFakeSpawn({ code: 0 });
  await verifyOutput('in.mp4', 'out.mp4', {
    ffmpegPath: '/usr/bin/ffmpeg',
    spawn,
    stat: statFactory(1000, 500),
  });
  const { cmd, args } = spawn.calls[0];
  assert.equal(cmd, '/usr/bin/ffmpeg');
  assert.deepEqual(args, ['-v', 'error', '-progress', 'pipe:1', '-nostats', '-i', 'out.mp4', '-f', 'null', '-']);
});

test('verifyOutput reports decode progress fractions from out_time_ms', async () => {
  const spawn = createFakeSpawn({
    chunks: ['out_time_ms=500000\n', 'out_time_ms=1000000\n', 'progress=end\n'],
    code: 0,
    stderr: '',
  });
  const fractions = [];
  await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
    durationMs: 2000, // 2s = 2,000,000 µs total
    onProgress: (f) => fractions.push(f),
  });
  // 0.5s/2s = 0.25, 1s/2s = 0.5, then a clean exit completes the line to 1.
  assert.deepEqual(fractions, [0.25, 0.5, 1]);
});

test('verifyOutput never reports progress when the duration is unknown', async () => {
  const spawn = createFakeSpawn({
    chunks: ['out_time_ms=500000\n', 'progress=end\n'],
    code: 0,
    stderr: '',
  });
  const fractions = [];
  await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
    durationMs: 0,
    onProgress: (f) => fractions.push(f),
  });
  assert.deepEqual(fractions, [], 'no fraction is possible without a duration');
});

test('verifyOutput clamps progress beyond the duration and ignores regressions', async () => {
  const spawn = createFakeSpawn({
    chunks: ['out_time_ms=3000000\n', 'out_time_ms=1000000\n'],
    code: 0,
    stderr: '',
  });
  const fractions = [];
  await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
    durationMs: 2000,
    onProgress: (f) => fractions.push(f),
  });
  // 3s/2s clamps to 1; the later 1s line is a regression and is ignored;
  // the clean exit does not re-report 1.
  assert.deepEqual(fractions, [1]);
});

test('verifyOutput does not complete the percentage when the decode fails', async () => {
  const spawn = createFakeSpawn({
    chunks: ['out_time_ms=500000\n'],
    code: 1,
    stderr: 'corrupt',
  });
  const fractions = [];
  await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
    durationMs: 2000,
    onProgress: (f) => fractions.push(f),
  });
  assert.deepEqual(fractions, [0.25], 'partial progress only, no completion');
});

test('verifyOutput reports the decode child via onChild', async () => {
  // A custom spawn whose child we hold a reference to, so we can assert
  // onChild receives that exact child (the one a signal would need to kill).
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout.resume = () => {};
  const spawn = () => {
    queueMicrotask(() => child.emit('close', 0));
    return child;
  };
  const reported = [];
  await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
    onChild: (c) => reported.push(c),
  });
  assert.equal(reported.length, 1, 'onChild called once');
  assert.equal(reported[0], child, 'onChild received the spawned decode child');
});

test('verifyOutput kills the decode child and reports timeout when it exceeds the budget', async () => {
  const spawn = createFakeSpawn({ hang: true });
  const children = [];
  // Use a tiny timeout so the test runs fast.
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
    onChild: (c) => children.push(c),
    timeoutMs: 50,
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some((r) => /decode check timed out after 0s/.test(r)));
  assert.equal(children[0].killed, 'SIGKILL', 'the stuck decode child is killed');
});

test('verifyOutput clamps a huge play-time budget to the setTimeout max instead of collapsing to 1ms', async () => {
  // ~25 days of media time: 1x still overflows 2^31-1 ms, which Node would
  // clamp to 1 ms and fail the check instantly. The clamp must keep it pending.
  const spawn = createFakeSpawn({ hang: true });
  let child;
  const pending = verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
    durationMs: 2_200_000_000,
    onChild: (c) => { child = c; },
  });
  const outcome = await Promise.race([
    pending.then((v) => `resolved: ${v.ok}`, (err) => `rejected: ${err.message}`),
    new Promise((r) => setTimeout(() => r('pending'), 100)),
  ]);
  assert.equal(outcome, 'pending', 'a huge budget must not fire immediately');
  // Clean up: close the child so the internal timer is cleared and the promise
  // settles, leaving no dangling timer to hold the event loop open.
  child.emit('close', 0);
  await pending;
});

/**
 * Dispatching spawn for the subtitle-count tests: the decode check (any args
 * without -show_entries) exits with `decodeCode`, and the ffprobe call on the
 * output reports `outputSubtitleStreams` subtitle streams (or fails with
 * `probeCode` when set).
 */
function subtitleSpawn({ outputSubtitleStreams = 0, probeCode = 0, decodeCode = 0 } = {}) {
  return (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.resume = () => {};
    queueMicrotask(() => {
      if (args.includes('-show_entries')) {
        if (probeCode === 0) {
          const streams = [
            { codec_type: 'video' },
            { codec_type: 'audio' },
            ...Array.from({ length: outputSubtitleStreams }, () => ({ codec_type: 'subtitle' })),
          ];
          child.stdout.emit('data', Buffer.from(JSON.stringify({ streams })));
        }
        child.emit('close', probeCode);
        return;
      }
      child.emit('close', decodeCode);
    });
    return child;
  };
}

test('verifyOutput ok when the output has the same subtitle count as the source', async () => {
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn: subtitleSpawn({ outputSubtitleStreams: 2 }),
    stat: statFactory(1000, 500),
    expectedSubtitles: 2,
  });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.reasons, []);
});

test('verifyOutput not ok when the output lost a subtitle stream', async () => {
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn: subtitleSpawn({ outputSubtitleStreams: 0 }),
    stat: statFactory(1000, 500),
    expectedSubtitles: 2,
  });
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.reasons.some((r) => /output has 0 subtitle stream\(s\), expected 2/.test(r)),
    `expected a subtitle-count reason, got ${JSON.stringify(verdict.reasons)}`,
  );
});

test('verifyOutput not ok when the subtitle count cannot be verified', async () => {
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn: subtitleSpawn({ probeCode: 1 }),
    stat: statFactory(1000, 500),
    expectedSubtitles: 1,
  });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.reasons.some((r) => /subtitle count could not be verified/.test(r)));
});

test('verifyOutput skips the subtitle check when expectedSubtitles is not given', async () => {
  const spawn = createFakeSpawn({ code: 0, stderr: '' });
  const verdict = await verifyOutput('in.mp4', 'out.mp4', {
    spawn,
    stat: statFactory(1000, 500),
  });
  assert.equal(verdict.ok, true);
  assert.equal(spawn.calls.length, 1, 'only the decode check runs');
});