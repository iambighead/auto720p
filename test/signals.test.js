import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerSignalCleanup } from '../src/signals.js';

// Each test uses a unique event name so a leaked handler can never interfere
// with another test; process.emit invokes the registered handler synchronously
// without triggering any real OS signal action.
function setup({ partial = '/v/movie.mp4.265.mp4', unlinkThrows = false, complete = false } = {}) {
  const state = { removed: [], written: [], exited: [], stopped: 0 };
  let current = partial;
  const unregister = registerSignalCleanup({
    getPartialOutput: () => current,
    stopChild: () => { state.stopped += 1; },
    outputComplete: () => complete,
    unlink: (p) => {
      if (unlinkThrows) throw new Error('ENOENT');
      state.removed.push(p);
    },
    write: (m) => state.written.push(m),
    exit: (code) => state.exited.push(code),
    signals: ['SIG_TEST'],
  });
  return { state, unregister, setCurrent: (v) => { current = v; } };
}

test('signal removes the partial output, prints a notice, and exits 130', () => {
  const { state, unregister } = setup();
  try {
    process.emit('SIG_TEST');
    assert.equal(state.stopped, 1, 'child stopped before removal');
    assert.deepEqual(state.removed, ['/v/movie.mp4.265.mp4']);
    assert.equal(state.written.length, 1);
    assert.ok(state.written[0].includes('removed partial output'));
    assert.ok(state.written[0].includes('/v/movie.mp4.265.mp4'));
    assert.deepEqual(state.exited, [130]);
  } finally {
    unregister();
  }
});

test('signal during verification preserves the complete output and asks for a manual check', () => {
  const { state, unregister } = setup({ complete: true });
  try {
    process.emit('SIG_TEST');
    assert.deepEqual(state.removed, [], 'the complete output must not be deleted');
    assert.equal(state.written.length, 1);
    assert.ok(state.written[0].includes('verification incomplete'), 'mentions verification');
    assert.ok(state.written[0].includes('manual check required'), 'asks for a manual check');
    assert.ok(state.written[0].includes('/v/movie.mp4.265.mp4'), 'names the preserved file');
    assert.deepEqual(state.exited, [130]);
  } finally {
    unregister();
  }
});

test('signal with no partial output just exits (nothing removed)', () => {
  const { state, unregister } = setup({ partial: null });
  try {
    process.emit('SIG_TEST');
    assert.equal(state.stopped, 1);
    assert.deepEqual(state.removed, []);
    assert.deepEqual(state.written, []);
    assert.deepEqual(state.exited, [130]);
  } finally {
    unregister();
  }
});

test('signal still exits when removal fails (best effort)', () => {
  const { state, unregister } = setup({ unlinkThrows: true });
  try {
    process.emit('SIG_TEST');
    assert.deepEqual(state.removed, []);
    assert.deepEqual(state.written, [], 'no notice when removal failed');
    assert.deepEqual(state.exited, [130]);
  } finally {
    unregister();
  }
});

test('unregister removes the handler so later signals do nothing', () => {
  const { state, unregister } = setup();
  unregister();
  process.emit('SIG_TEST');
  assert.deepEqual(state.exited, [], 'handler was removed');
  assert.deepEqual(state.removed, []);
});

test('the default write sends the notice to stderr, not stdout', () => {
  // Pin the fix: the interrupt notice is a diagnostic and must go to stderr,
  // so process.exit(130) cannot drop it when stdout is a buffered pipe. This
  // exercises the module defaults (write/exit are NOT injected), so it
  // intercepts the real streams and exit and restores them afterwards.
  const stderrWrites = [];
  const stdoutWrites = [];
  const exited = [];
  const origStderrWrite = process.stderr.write;
  const origStdoutWrite = process.stdout.write;
  const origExit = process.exit;
  process.stderr.write = (m) => { stderrWrites.push(String(m)); return true; };
  process.stdout.write = (m) => { stdoutWrites.push(String(m)); return true; };
  process.exit = (code) => { exited.push(code); };
  let unregister;
  try {
    unregister = registerSignalCleanup({
      getPartialOutput: () => '/v/movie.mp4.265.mp4',
      stopChild: () => {},
      outputComplete: () => false,
      unlink: () => {},
      signals: ['SIG_TEST_DEFAULT'],
    });
    process.emit('SIG_TEST_DEFAULT');
    assert.equal(stderrWrites.length, 1, 'the notice went to stderr');
    assert.ok(stderrWrites[0].includes('removed partial output'));
    assert.equal(stdoutWrites.length, 0, 'nothing was written to stdout');
    assert.deepEqual(exited, [130]);
  } finally {
    if (unregister) unregister();
    process.stderr.write = origStderrWrite;
    process.stdout.write = origStdoutWrite;
    process.exit = origExit;
  }
});