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

test('debug prints a "d" marker line', () => {
  const stream = fakeStream();
  stream.isTTY = false;
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.debug('the command');
  assert.equal(stream.written.join(''), 'd the command\n');
});

test('title is followed by a blank line', () => {
  const stream = fakeStream();
  stream.isTTY = false;
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.title('auto720p v0.0.1');
  assert.equal(stream.written.join(''), 'auto720p v0.0.1\n\n');
});

test('blank writes a single empty line', () => {
  const stream = fakeStream();
  stream.isTTY = false;
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.blank();
  assert.equal(stream.written.join(''), '\n');
});

test('progress renders the bar at 0, 0.5, 1', () => {
  const stream = fakeStream(); // TTY: every fraction draws in place
  const ui = createUi({ stream, isTTY: true, colorEnabled: false });
  ui.progress('a.mp4', 0);
  ui.progress('a.mp4', 0.5);
  ui.progress('a.mp4', 1);
  const out = stream.written.join('');
  assert.ok(out.includes(`[${'░'.repeat(30)}]   0.0%`), 'empty bar at 0%');
  assert.ok(out.includes(`[${'█'.repeat(15)}${'░'.repeat(15)}]  50.0%`), 'half bar at 50%');
  assert.ok(out.includes(`[${'█'.repeat(30)}] 100.0%`), 'full bar at 100%');
});

test('progress clamps out-of-range fractions', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: true, colorEnabled: false });
  ui.progress('a.mp4', -1);
  ui.progress('a.mp4', 2);
  const out = stream.written.join('');
  assert.ok(out.includes(`[${'░'.repeat(30)}]   0.0%`), 'negative clamps to 0%');
  assert.ok(out.includes(`[${'█'.repeat(30)}] 100.0%`), 'above 1 clamps to 100%');
});

test('progressIndeterminate draws the label with an activity frame on a TTY', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: true, colorEnabled: false });
  ui.progressIndeterminate('1 / 1 - a.mp4');
  const out = stream.written.join('');
  assert.ok(out.includes('1 / 1 - a.mp4'), 'label shown');
  assert.ok(out.includes('⠋'), 'activity frame shown');
  assert.ok(!out.includes('%'), 'no percentage when the duration is unknown');
});

test('progressIndeterminate cycles frames on successive updates', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: true, colorEnabled: false });
  ui.progressIndeterminate('a.mp4');
  ui.progressIndeterminate('a.mp4');
  const out = stream.written.join('');
  assert.ok(out.includes('⠋'), 'first frame');
  assert.ok(out.includes('⠙'), 'second frame');
});

test('progressIndeterminate draws nothing when not a TTY', () => {
  const stream = fakeStream();
  stream.isTTY = false;
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.progressIndeterminate('a.mp4');
  assert.equal(stream.written.join(''), '', 'nothing drawn when piped');
});

test('progress appends the eta suffix after the percent', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.progress('1 / 1 - a.mp4', 1, '5 minutes left');
  const out = stream.written.join('');
  assert.ok(out.includes('100.0% 5 minutes left'));
});

test('progress omits the eta suffix when empty', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.progress('1 / 1 - a.mp4', 1);
  const out = stream.written.join('');
  assert.ok(out.includes('100.0%'));
  assert.ok(!out.includes('left'));
});

test('spinnerProgress appends a percentage suffix to the active spinner line', () => {
  const stream = fakeStream();
  const timer = fakeTimer();
  const ui = createUi({
    stream, isTTY: true, colorEnabled: false,
    setIntervalFn: timer.setInterval, clearIntervalFn: timer.clearInterval,
  });

  ui.startSpinner('verifying a.mp4.265.mp4');
  ui.spinnerProgress(0.42);
  timer.tick();
  const out = stripAnsi(stream.written.join(''));
  assert.ok(out.includes('verifying a.mp4.265.mp4  42%'), `expected the suffix on the spinner line, got "${out}"`);
  assert.ok(out.includes('⠋'), 'the spinner frame stays in front');
});

test('spinnerProgress clamps out-of-range fractions', () => {
  const stream = fakeStream();
  const timer = fakeTimer();
  const ui = createUi({
    stream, isTTY: true, colorEnabled: false,
    setIntervalFn: timer.setInterval, clearIntervalFn: timer.clearInterval,
  });

  ui.startSpinner('a.mp4');
  ui.spinnerProgress(-1);
  timer.tick();
  ui.spinnerProgress(2);
  timer.tick();
  const out = stripAnsi(stream.written.join(''));
  assert.ok(out.includes('a.mp4   0%'), `expected 0%, got "${out}"`);
  assert.ok(out.includes('a.mp4 100%'), `expected 100%, got "${out}"`);
});

test('spinnerProgress draws nothing when the spinner is not active (non-TTY)', () => {
  const stream = fakeStream();
  stream.isTTY = false;
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.startSpinner('verifying a.mp4');
  ui.spinnerProgress(0.5);
  assert.equal(stream.written.join(''), '');
});

test('startSpinner resets a stale percentage suffix', () => {
  const stream = fakeStream();
  const timer = fakeTimer();
  const ui = createUi({
    stream, isTTY: true, colorEnabled: false,
    setIntervalFn: timer.setInterval, clearIntervalFn: timer.clearInterval,
  });

  ui.startSpinner('verifying a.mp4');
  ui.spinnerProgress(0.42);
  timer.tick();
  // A new spinner (e.g. the next file's probe) must not inherit the suffix.
  ui.startSpinner('probing b.mp4');
  timer.tick();
  const out = stripAnsi(stream.written.join(''));
  assert.ok(out.includes('probing b.mp4'), 'new spinner line drawn');
  const lastLine = out.split('\r\x1b[K').pop();
  assert.ok(!lastLine.includes('%'), `stale suffix leaked into the new line: "${lastLine}"`);
});

test('spinnerProgress suffix survives a terminal resize', () => {
  const stream = fakeStream();
  stream.columns = 40;
  const timer = fakeTimer();
  const ui = createUi({
    stream, isTTY: true, colorEnabled: false,
    setIntervalFn: timer.setInterval, clearIntervalFn: timer.clearInterval,
  });
  const lastDrawn = () => stripAnsi(stream.written.join('').split('\r\x1b[K').pop());

  ui.startSpinner('verifying a.mp4.265.mp4');
  ui.spinnerProgress(0.5);
  assert.ok(lastDrawn().includes('50%'), 'suffix drawn');

  stream.columns = 60;
  stream.emit('resize');
  assert.ok(lastDrawn().includes('50%'), 'suffix survives the resize redraw');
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

test('spinnerToInfo stops the spinner and prints an info line', () => {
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
  assert.equal(timer.timers.length, 1, 'spinner is running');
  ui.spinnerToInfo('scanning done');
  assert.equal(timer.timers.length, 0, 'spinner timer is cleared');
  const out = stream.written.join('');
  assert.ok(out.includes('i scanning done\n'), 'the settled info line is printed');
});

test('status lines use icons per state', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.status('b.mp4', 'failed', 'err');
  ui.status('d.mp4', 'mystery', 'x'); // unknown state falls back to the dim dot
  const out = stream.written.join('');
  assert.ok(out.includes('✗ b.mp4 err'));
  assert.ok(out.includes('· d.mp4 x'));
});

test('status queued uses green checkmark, plain uses uncolored period', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: true, colorEnabled: true });
  ui.status('a.mp4', 'queued', '1080p');
  ui.status('b.mp4', 'plain', '480p');
  const out = stream.written.join('');
  // queued: green-wrapped √
  assert.ok(out.includes('\x1b[32m√\x1b[0m a.mp4'));
  // plain: bare period with no ANSI color codes around it
  assert.ok(out.includes('. b.mp4'));
  const plainLine = out.split('\n').find((l) => l.includes('b.mp4'));
  assert.ok(!/\x1b\[[0-9;]*m\./.test(plainLine), 'plain marker must not be colored');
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

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

test('status trims a long filename so the line fits the terminal width', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false, columns: 20 });
  ui.status('a-very-long-filename.mp4', 'queued', '1080p');
  const line = stripAnsi(stream.written.join('')).split('\n')[0];
  assert.ok(line.includes('...'), 'ellipsis appended');
  assert.ok(line.length <= 20, `line exceeds width: "${line}" (${line.length})`);
});

test('status leaves a filename that fits untouched', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false, columns: 40 });
  ui.status('short.mp4', 'queued', '1080p');
  const out = stream.written.join('');
  assert.ok(out.includes('short.mp4'));
  assert.ok(!out.includes('...'), 'no ellipsis when it fits');
});

test('status does not trim when the terminal width is unknown', () => {
  const stream = fakeStream(); // no columns
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.status('a-very-long-filename.mp4', 'queued', '1080p');
  const out = stream.written.join('');
  assert.ok(out.includes('a-very-long-filename.mp4'), 'full filename kept');
  assert.ok(!out.includes('...'));
});

test('progress trims a long label so the line fits the terminal width', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false, columns: 60 });
  ui.progress('1 / 1 - a-very-long-filename.mp4', 1);
  const line = stripAnsi(stream.written.join('')).split('\n')[0];
  assert.ok(line.includes('...'), 'ellipsis appended');
  assert.ok(line.length <= 60, `line exceeds width: "${line}" (${line.length})`);
});

test('progress redraws at the new width when the terminal is resized', () => {
  const stream = fakeStream();
  stream.columns = 60;
  const ui = createUi({ stream, isTTY: true, colorEnabled: false });
  const lastDrawn = () => stripAnsi(stream.written.join('').split('\r\x1b[K').pop());

  ui.progress('1 / 1 - a-very-long-filename.mp4', 0.5);
  assert.equal(lastDrawn().length, 60, 'drawn to fit the initial 60-column width');

  stream.columns = 40;
  stream.emit('resize');
  assert.equal(lastDrawn().length, 40, 'redrawn to fit the new 40-column width');
});

test('result right-aligns the queue number to the total width', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  // total=123 -> 3-digit width: single digit gets 2 spaces, 2 digits get 1.
  ui.result(1, 123, true, 'a.mp4', '');
  ui.result(12, 123, true, 'b.mp4', '');
  ui.result(123, 123, true, 'c.mp4', '');
  const lines = stripAnsi(stream.written.join('')).split('\n');
  assert.ok(lines[0].startsWith('  1 - '), `expected "  1 - ", got "${lines[0]}"`);
  assert.ok(lines[1].startsWith(' 12 - '), `expected " 12 - ", got "${lines[1]}"`);
  assert.ok(lines[2].startsWith('123 - '), `expected "123 - ", got "${lines[2]}"`);
});

test('result uses a green check on success and a red x on failure', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: true, colorEnabled: true });
  ui.result(1, 2, true, 'a.mp4', '');
  ui.result(2, 2, false, 'b.mp4', '');
  const out = stream.written.join('');
  assert.ok(out.includes('\x1b[32m√\x1b[0m'), 'green check on success');
  assert.ok(out.includes('\x1b[31mx\x1b[0m'), 'red x on failure');
});

test('result includes the filename and the size detail', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.result(1, 1, true, 'a.mp4', '(10GB -> 2.5GB)');
  const line = stripAnsi(stream.written.join('')).split('\n')[0];
  assert.ok(line.includes('a.mp4'), 'filename present');
  assert.ok(line.includes('(10GB -> 2.5GB)'), 'size detail present');
});

test('status strips escape sequences from the filename but keeps UI colors', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: true, colorEnabled: true });
  ui.status('\x1b[31mfake.mp4\x1b[0m', 'queued', '1080p');
  const out = stream.written.join('');
  assert.ok(out.includes('fake.mp4'), 'filename text present');
  assert.ok(out.includes('\x1b[32m'), 'UI green check color preserved');
  assert.ok(!out.includes('\x1b[31m'), 'filename red escape stripped');
});

test('status strips escape sequences from the detail (error message)', () => {
  // A probe failure message embeds the file path, which may carry escapes.
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.status('evil.mp4', 'failed', 'ffprobe failed for /v/evil\x1b[31m.mp4');
  const out = stream.written.join('');
  assert.ok(out.includes('evil.mp4'), 'filename present');
  assert.ok(out.includes('ffprobe failed for /v/evil.mp4'), 'detail text present');
  assert.ok(!out.includes('\x1b'), 'no escape sequences reach the stream');
});

test('result strips escape sequences from the filename', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.result(1, 1, true, '\x1b[31mfake.mp4\x1b[0m', '(10GB)');
  const out = stream.written.join('');
  assert.ok(out.includes('fake.mp4'), 'filename text present');
  assert.ok(!out.includes('\x1b'), 'no escape sequences reach the stream');
});

test('info strips escape sequences from the message', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.info('found \x1b[31mfake.mp4\x1b[0m');
  const out = stream.written.join('');
  assert.ok(out.includes('fake.mp4'), 'filename text present');
  assert.ok(!out.includes('\x1b'), 'no escape sequences reach the stream');
});

test('progress strips escape sequences from the label', () => {
  const stream = fakeStream();
  const ui = createUi({ stream, isTTY: false, colorEnabled: false });
  ui.progress('\x1b[31mfake.mp4\x1b[0m', 1, '');
  const out = stream.written.join('');
  assert.ok(out.includes('fake.mp4'), 'filename text present');
  assert.ok(!out.includes('\x1b'), 'no escape sequences reach the stream');
});