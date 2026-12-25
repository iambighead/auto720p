import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { createUi } from '../src/ui.js';

function fakeStream() {
  const stream = new EventEmitter();
  stream.written = [];
  stream.isTTY = true;
  stream.write = (text) => { stream.written.push(text); return true; };
  return stream;
}

function fakeTimer() {
  const timers = [];
  return {
    setInterval: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearInterval: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    tick: () => { for (const t of [...timers]) t.fn(); },
    timers,
  };
}

test('colors disabled when not a TTY', () => {
  const stream = fakeStream();
  stream.isTTY = false;
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.info('hello');
  assert.equal(stream.written.join(''), 'i hello\n');
  assert.ok(!stream.written.join('').includes('\x1b['));
});

test('colors enabled on TTY', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: true, colorEnabled: true });
  ui.info('hello');
  assert.ok(stream.written.join('').includes('\x1b[36m'));
});

test('progressBar renders at 0, 0.5, 1', () => {
  const ui = createUi({ stream: fakeStream(), isTTY: false, colorEnabled: false });
  const zero = ui.progressBar(0, 10);
  const half = ui.progressBar(0.5, 10);
  const full = ui.progressBar(1, 10);
  assert.match(zero, /^\[░{10}\]\s+0\.0%$/);
  assert.match(half, /^\[█{5}░{5}\]\s+50\.0%$/);
  assert.match(full, /^\[█{10}\]\s+100\.0%$/);
});

test('progressBar clamps out-of-range fractions', () => {
  const ui = createUi({ stream: fakeStream(), isTTY: false, colorEnabled: false });
  assert.match(ui.progressBar(-1, 10), /0\.0%/);
  assert.match(ui.progressBar(2, 10), /100\.0%/);
});

test('spinner advances frames with injected timer', () => {
  const stream = fakeStream();
  const timer = fakeTimer();
  const ui = createUi({
    stream,
    isTTY: true,
    colorEnabled: false,
    setIntervalFn: timer.setInterval,
    clearIntervalFn: timer.clearInterval,
  });
  ui.startSpinner('working');
  assert.equal(timer.timers.length, 1);
  const firstWrite = stream.written.join('');
  assert.ok(firstWrite.includes('⠋'));
  timer.tick();
  const afterTick = stream.written.join('');
  assert.ok(afterTick.includes('⠙'));
  ui.stopSpinner();
  assert.equal(timer.timers.length, 0);
});

test('status lines use icons per state', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.status('a.mp4', 'done', 'out');
  ui.status('b.mp4', 'failed', 'err');
  ui.status('c.mp4', 'skipped', '480p');
  const out = stream.written.join('');
  assert.ok(out.includes('✓ a.mp4 out'));
  assert.ok(out.includes('✗ b.mp4 err'));
  assert.ok(out.includes('– c.mp4 480p'));
});

test('summary prints counts', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.summary({ converted: 2, skipped: 1, failed: 3 });
  const out = stream.written.join('');
  assert.ok(out.includes('converted'));
  assert.ok(out.includes('2'));
  assert.ok(out.includes('3'));
});