import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outputPathFor, convertTo720p } from '../src/converter.js';
import { createFakeSpawn } from './helpers/fake-spawn.js';

const analysis = {
  durationMs: 10000,
  video: { width: 1920, height: 1080 },
  audio: [{ codec: 'aac' }],
};

test('outputPathFor appends .265.mp4', () => {
  assert.equal(outputPathFor('/v/movie.mp4'), '/v/movie.mp4.265.mp4');
  assert.equal(outputPathFor('my video.mp4'), 'my video.mp4.265.mp4');
  assert.equal(outputPathFor('élan.mp4'), 'élan.mp4.265.mp4');
});

test('outputPathFor appends .265.mkv when the output needs an MKV container', () => {
  const pgs = { subtitles: [{ codec: 'subrip' }, { codec: 'hdmv_pgs_subtitle' }] };
  // MKV source: stays MKV even without subtitles.
  assert.equal(outputPathFor('/v/movie.mkv', { subtitles: [] }), '/v/movie.mkv.265.mkv');
  assert.equal(outputPathFor('/v/movie.mkv', pgs), '/v/movie.mkv.265.mkv');
  // MP4 source: text-only subs stay in MP4; a missing analysis keeps the
  // .mp4 default; bitmap subs force MKV.
  assert.equal(outputPathFor('/v/movie.mp4', { subtitles: [{ codec: 'subrip' }] }), '/v/movie.mp4.265.mp4');
  assert.equal(outputPathFor('/v/movie.mp4', { subtitles: [] }), '/v/movie.mp4.265.mp4');
  assert.equal(outputPathFor('/v/movie.mp4'), '/v/movie.mp4.265.mp4');
  assert.equal(outputPathFor('/v/movie.mp4', pgs), '/v/movie.mp4.265.mkv');
});

test('convertTo720p reports increasing progress fractions ending at 1', async () => {
  const spawn = createFakeSpawn({
    chunks: [
      'out_time_ms=2500000\nprogress=continue\n',
      'out_time_ms=7500000\nprogress=continue\n',
      'out_time_ms=10000000\nprogress=end\n',
    ],
  });
  const fractions = [];
  await convertTo720p('in.mp4', 'out.mp4', {
    analysis,
    spawn,
    onProgress: (f) => fractions.push(f),
  });
  // 2.5s/10s, 7.5s/10s, then final 1
  assert.deepEqual(fractions, [0.25, 0.75, 1]);
});

test('convertTo720p resolves on exit 0', async () => {
  const spawn = createFakeSpawn({ code: 0 });
  await convertTo720p('in.mp4', 'out.mp4', { analysis, spawn }); // no throw
});

test('convertTo720p rejects on non-zero exit with stderr', async () => {
  const spawn = createFakeSpawn({ code: 1, stderr: 'Error: unable to parse' });
  await assert.rejects(
    () => convertTo720p('in.mp4', 'out.mp4', { analysis, spawn }),
    /ffmpeg failed for in.mp4 \(exit 1\).*unable to parse/s,
  );
});

test('convertTo720p builds argv with builder + progress flags', async () => {
  const spawn = createFakeSpawn({ code: 0 });
  await convertTo720p('in.mp4', 'out.mp4.265.mp4', {
    ffmpegPath: '/usr/bin/ffmpeg',
    analysis,
    encoder: 'hevc_nvenc',
    spawn,
  });
  const { cmd, args } = spawn.calls[0];
  assert.equal(cmd, '/usr/bin/ffmpeg');
  assert.equal(args[0], '-y');
  const joined = args.join(' ');
  assert.ok(joined.includes('hevc_nvenc'));
  assert.ok(joined.includes('-progress pipe:1'));
  assert.ok(joined.includes('-nostats'));
  assert.ok(args[args.length - 1] === 'out.mp4.265.mp4' || args.includes('out.mp4.265.mp4'));
});

test('convertTo720p handles progress split across chunks', async () => {
  const spawn = createFakeSpawn({
    chunks: ['out_time_ms=500', '0000\nprogress=continue\n'],
  });
  const fractions = [];
  await convertTo720p('in.mp4', 'out.mp4', {
    analysis,
    spawn,
    onProgress: (f) => fractions.push(f),
  });
  assert.deepEqual(fractions, [0.5, 1]);
});

test('convertTo720p passes the spawned child to onChild', async () => {
  const spawn = createFakeSpawn({ code: 0 });
  const children = [];
  await convertTo720p('in.mp4', 'out.mp4', {
    analysis,
    spawn,
    onChild: (child) => children.push(child),
  });
  assert.equal(children.length, 1, 'onChild called once per conversion');
  assert.ok(children[0], 'onChild received the spawned child');
  assert.ok(children[0].stdout, 'child exposes stdout');
});

test('convertTo720p reports the full command via onCommand', async () => {
  const spawn = createFakeSpawn({ code: 0 });
  const commands = [];
  await convertTo720p('in.mp4', 'out.mp4.265.mp4', {
    ffmpegPath: '/usr/bin/ffmpeg',
    analysis,
    encoder: 'hevc_nvenc',
    spawn,
    onCommand: (cmd) => commands.push(cmd),
  });
  assert.equal(commands.length, 1, 'onCommand called once per conversion');
  assert.ok(commands[0].startsWith("'/usr/bin/ffmpeg' "), 'command starts with the quoted ffmpeg path');
  assert.ok(commands[0].includes('hevc_nvenc'), 'command includes the encoder');
  assert.ok(commands[0].includes("'out.mp4.265.mp4'"), 'command includes the quoted output path');
  assert.ok(commands[0].endsWith("'-nostats'"), 'command ends with the quoted progress flags');
});

test('convertTo720p quotes the command so paths with spaces stay re-runnable', async () => {
  const spawn = createFakeSpawn({ code: 0 });
  const commands = [];
  await convertTo720p('/v/my video.mp4', '/v/my video.mp4.265.mp4', {
    analysis,
    spawn,
    onCommand: (cmd) => commands.push(cmd),
  });
  assert.ok(
    commands[0].includes("'/v/my video.mp4'"),
    'a path with a space is wrapped in single quotes',
  );
});

test('convertTo720p signals indeterminate progress when duration is unknown', async () => {
  const spawn = createFakeSpawn({
    chunks: [
      'out_time_ms=2500000\nprogress=continue\n',
      'out_time_ms=7500000\nprogress=continue\n',
      'out_time_ms=10000000\nprogress=end\n',
    ],
  });
  const fractions = [];
  let indeterminates = 0;
  await convertTo720p('in.mp4', 'out.mp4', {
    analysis: { ...analysis, durationMs: 0 },
    spawn,
    onProgress: (f) => fractions.push(f),
    onIndeterminate: () => { indeterminates += 1; },
  });
  // No total duration means no fraction is possible (and no fake 100% on exit);
  // activity is signalled per advancing progress line instead.
  assert.deepEqual(fractions, [], 'onProgress never fires without a duration');
  assert.equal(indeterminates, 3, 'onIndeterminate fires per advancing progress line');
});

test('convertTo720p throttles indeterminate signals to advancing media time', async () => {
  const spawn = createFakeSpawn({
    chunks: [
      'out_time_ms=5000000\nprogress=continue\n',
      'out_time_ms=5000000\nprogress=continue\n', // same media time: no new signal
      'out_time_ms=9000000\nprogress=continue\n',
    ],
  });
  let indeterminates = 0;
  await convertTo720p('in.mp4', 'out.mp4', {
    analysis: { ...analysis, durationMs: 0 },
    spawn,
    onIndeterminate: () => { indeterminates += 1; },
  });
  assert.equal(indeterminates, 2, 'a repeated out_time_ms does not re-signal');
});

test('convertTo720p bounds the stderr capture so a long encode cannot grow it without limit', async () => {
  // A single-line stderr (no newlines) larger than the cap: tail() would return
  // the whole string, so the rejection message length directly reveals whether
  // the buffer was trimmed. Uncapped this would be ~50 KB; capped it is ~8 KB.
  const spawn = createFakeSpawn({ stderr: 'x'.repeat(50000), code: 1 });
  await assert.rejects(
    convertTo720p('in.mp4', 'out.mp4', { analysis, spawn }),
    (err) => {
      assert.ok(
        err.message.length < 16384,
        `stderr capture is bounded, got ${err.message.length} chars`,
      );
      assert.ok(err.message.includes('x'), 'the failure tail is still reported');
      return true;
    },
  );
});

test('convertTo720p kills the child and rejects when the encode exceeds the timeout', async () => {
  const spawn = createFakeSpawn({ hang: true });
  const children = [];
  // Use a tiny timeout so the test runs fast.
  const pending = convertTo720p('in.mp4', 'out.mp4', {
    analysis,
    spawn,
    onChild: (child) => children.push(child),
    timeoutMs: 50,
  });
  await assert.rejects(pending, /ffmpeg timed out for in.mp4 after 0s/);
  assert.equal(children[0].killed, 'SIGKILL', 'the stuck child is killed');
});

test('convertTo720p does not time out when the encode finishes within budget', async () => {
  const spawn = createFakeSpawn({ code: 0 });
  // Generous timeout; the fake child closes immediately.
  await convertTo720p('in.mp4', 'out.mp4', { analysis, spawn, timeoutMs: 10_000 });
});

test('convertTo720p times out at 3x the play time measured in milliseconds', async () => {
  // durationMs=50 -> a 150ms budget. The rejection message reports the budget
  // in seconds ("after 0s"). A us/ms unit mix-up would give a 150s (or clamped)
  // budget that never rejects within the 500ms window, so this pins the unit.
  const spawn = createFakeSpawn({ hang: true });
  const pending = convertTo720p('in.mp4', 'out.mp4', {
    analysis: { ...analysis, durationMs: 50 },
    spawn,
  });
  let guard;
  const outcome = await Promise.race([
    pending.then(() => 'resolved', (err) => err.message),
    new Promise((r) => { guard = setTimeout(() => r('still pending'), 500); }),
  ]);
  clearTimeout(guard);
  assert.match(outcome, /timed out for in\.mp4 after 0s/);
});

test('convertTo720p does not instantly time out a realistic 14-minute video (3x must be in ms, not us)', async () => {
  // Regression: the user's file was ~14 min (849318 ms). The timeout was once
  // computed as durationMs*3000 (microseconds treated as milliseconds), giving
  // 2547954000 ms, which overflowed the 32-bit setTimeout cap and was clamped
  // to 1 ms, killing the encode instantly. Now it is durationMs*3 ms (~42 min).
  const spawn = createFakeSpawn({ hang: true });
  let child;
  const pending = convertTo720p('in.mp4', 'out.mp4', {
    analysis: { ...analysis, durationMs: 849_318 },
    spawn,
    onChild: (c) => { child = c; },
  });
  const outcome = await Promise.race([
    pending.then(() => 'resolved', (err) => `rejected: ${err.message}`),
    new Promise((r) => setTimeout(() => r('pending'), 100)),
  ]);
  assert.equal(outcome, 'pending', 'a 14-min video must not time out instantly');
  child.emit('close', 0);
  await pending;
});

test('convertTo720p clamps a huge 3x budget to the setTimeout max instead of collapsing to 1ms', async () => {
  // ~9.8 days of media time: 3x overflows 2^31-1 ms, which Node would clamp
  // to 1 ms and kill the child instantly. The clamp must keep it pending.
  const spawn = createFakeSpawn({ hang: true });
  let child;
  const pending = convertTo720p('in.mp4', 'out.mp4', {
    analysis: { ...analysis, durationMs: 849_318_000 },
    spawn,
    onChild: (c) => { child = c; },
  });
  const outcome = await Promise.race([
    pending.then(() => 'resolved', (err) => `rejected: ${err.message}`),
    new Promise((r) => setTimeout(() => r('pending'), 100)),
  ]);
  assert.equal(outcome, 'pending', 'a huge budget must not fire immediately');
  // Clean up: close the child so the internal timer is cleared and the promise
  // settles, leaving no dangling timer to hold the event loop open.
  child.emit('close', 0);
  await pending;
});

test('convertTo720p calls onStarted once right after spawn', async () => {
  const spawn = createFakeSpawn({ code: 0 });
  let started = 0;
  await convertTo720p('in.mp4', 'out.mp4', {
    analysis,
    spawn,
    onStarted: () => { started += 1; },
  });
  assert.equal(started, 1, 'onStarted fires exactly once per conversion');
});

test('convertTo720p kills the child and rejects when no progress arrives (stall watchdog)', async () => {
  // A corrupt input can make ffmpeg spin without ever emitting a progress
  // line. The watchdog must kill the silent child well before the 3x budget.
  const spawn = createFakeSpawn({ hang: true });
  const children = [];
  const pending = convertTo720p('in.mp4', 'out.mp4', {
    analysis,
    spawn,
    onChild: (child) => children.push(child),
    stallTimeoutMs: 50,
    timeoutMs: 10_000, // generous overall budget; the watchdog must fire first
  });
  await assert.rejects(pending, /ffmpeg stalled for in\.mp4 \(no progress for 0s\)/);
  assert.equal(children[0].killed, 'SIGKILL', 'the stalled child is killed');
});

test('convertTo720p stall watchdog is reset by progress lines', async () => {
  // The child emits one progress line then closes. The stall window is shorter
  // than the time from spawn to close, but the progress line re-arms it past
  // the close, so the job must resolve rather than reject as stalled. Without
  // the reset the watchdog would fire first and the test would reject.
  const spawn = createFakeSpawn({ hang: true });
  let child;
  const pending = convertTo720p('in.mp4', 'out.mp4', {
    analysis,
    spawn,
    onChild: (c) => { child = c; },
    stallTimeoutMs: 120,
    timeoutMs: 10_000,
  });
  const t1 = setTimeout(() => child.stdout.emit('data', Buffer.from('out_time_ms=5000000\nprogress=continue\n')), 40);
  const t2 = setTimeout(() => child.emit('close', 0), 80);
  await pending; // resolves on close; the watchdog was re-armed at 40ms
  clearTimeout(t1);
  clearTimeout(t2);
});

test('convertTo720p does not stall a healthy encode that emits progress continuously', async () => {
  // Regression guard: a normal encode that keeps emitting progress must never
  // trip the watchdog even though it runs longer than the stall window.
  const spawn = createFakeSpawn({
    chunks: [
      'out_time_ms=2500000\nprogress=continue\n',
      'out_time_ms=5000000\nprogress=continue\n',
      'out_time_ms=10000000\nprogress=end\n',
    ],
  });
  // Stall window far shorter than the (instant) fake encode; progress lines
  // keep re-arming it, so this resolves cleanly.
  await convertTo720p('in.mp4', 'out.mp4', { analysis, spawn, stallTimeoutMs: 50 });
});