import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitize } from '../src/util.js';

test('sanitize strips CSI color and graphic codes', () => {
  assert.equal(sanitize('\x1b[31mred\x1b[0m'), 'red');
  assert.equal(sanitize('\x1b[1;32mgreen\x1b[0m'), 'green');
});

test('sanitize strips cursor and erase sequences', () => {
  assert.equal(sanitize('\x1b[2J\x1b[H'), '');
  assert.equal(sanitize('a\x1b[Kb'), 'ab');
  assert.equal(sanitize('\x1b[2A\x1b[2Bmid'), 'mid');
});

test('sanitize strips OSC 52 clipboard writes (BEL and ST terminated)', () => {
  assert.equal(sanitize('hi\x1b]52;c;SECRETSYNTHESIZED\x07'), 'hi');
  assert.equal(sanitize('hi\x1b]52;c;SECRETSYNTHESIZED\x1b\\'), 'hi');
});

test('sanitize strips two-character ESC sequences and DCS strings', () => {
  // ESC + final (e.g. ESC c reset, ESC M reverse-index) is consumed whole.
  assert.equal(sanitize('a\x1bcb'), 'ab');
  assert.equal(sanitize('a\x1bMb'), 'ab');
  // DCS/SOS/PM/APC strings terminated by ST are consumed whole.
  assert.equal(sanitize('a\x1bPqqq\x1b\\b'), 'ab');
  // A 3-char ESC intermediate sequence (ESC ( B charset selection) is also
  // consumed whole: intermediates (0x20-0x2f) then a final byte (0x30-0x7e).
  assert.equal(sanitize('a\x1b(Bb'), 'ab');
});

test('sanitize strips C0 controls except newline, plus DEL and C1', () => {
  assert.equal(sanitize('a\x00b\x07c'), 'abc'); // NUL, BEL removed
  assert.equal(sanitize('a\tb'), 'ab'); // tab removed
  assert.equal(sanitize('a\x7fb'), 'ab'); // DEL removed
  assert.equal(sanitize('a\x9fb'), 'ab'); // C1 removed
  assert.equal(sanitize('line1\nline2'), 'line1\nline2'); // newline kept
});

test('sanitize keeps ordinary and non-ASCII text unchanged', () => {
  assert.equal(sanitize('movie.mp4'), 'movie.mp4');
  assert.equal(sanitize('élan/ünïcode.mp4'), 'élan/ünïcode.mp4');
  assert.equal(sanitize(''), '');
});

test('sanitize coerces non-string input', () => {
  assert.equal(sanitize(123), '123');
  assert.equal(sanitize(null), 'null');
});

test('sanitize is idempotent on already-clean text', () => {
  const clean = 'normal file (1080p / 2.3GB)';
  assert.equal(sanitize(sanitize(clean)), clean);
});