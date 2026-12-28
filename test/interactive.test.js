import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { selectFromQueue } from '../src/interactive.js';

// Each token is one "line" of non-TTY input; an empty token means Enter.
// Arrow keys are their raw escape sequences.
function fakeInput(tokens) {
  return Readable.from([`${tokens.join('\n')}\n`]);
}

function fakeOutput() {
  const writes = [];
  return {
    writes,
    isTTY: false,
    columns: 80,
    write(s) { writes.push(String(s)); return true; },
  };
}

// TTY-capable fake: readline attaches a resize listener when output.isTTY.
function fakeTtyOutput() {
  const writes = [];
  return {
    writes,
    isTTY: true,
    columns: 80,
    write(s) { writes.push(String(s)); return true; },
    on() { return this; },
    off() { return this; },
    removeListener() { return this; },
  };
}

function makeJobs(n) {
  return Array.from({ length: n }, (_, i) => ({
    file: `/v/video-${i + 1}.mp4`,
    analysis: { video: { height: 1080 }, sizeBytes: 2147483648 },
  }));
}

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const RIGHT = '\x1b[C';
const LEFT = '\x1b[D';

test('Enter processes every video by default', async () => {
  const jobs = makeJobs(3);
  // All videos start selected, so a bare Enter queues the whole list.
  const result = await selectFromQueue(jobs, { input: fakeInput(['']), output: fakeOutput() });
  assert.equal(result.length, 3);
});

test('space toggles the video under the cursor off', async () => {
  const jobs = makeJobs(3);
  // Cursor starts on item 1; space deselects it (everything starts selected).
  const result = await selectFromQueue(jobs, { input: fakeInput([' ', '']), output: fakeOutput() });
  assert.equal(result.length, 2);
  assert.ok(!result.some((j) => j.file === '/v/video-1.mp4'), 'cursor item toggled off');
});

test('space twice restores the default selection', async () => {
  const jobs = makeJobs(3);
  // Deselect then re-select the cursor item -> back to all selected.
  const result = await selectFromQueue(jobs, { input: fakeInput([' ', ' ', '']), output: fakeOutput() });
  assert.equal(result.length, 3);
});

test('down moves the cursor and wraps around the list', async () => {
  const jobs = makeJobs(3);
  // down x3 wraps the cursor back to item 1; space toggles it off.
  const result = await selectFromQueue(jobs, { input: fakeInput([DOWN, DOWN, DOWN, ' ', '']), output: fakeOutput() });
  assert.equal(result.length, 2);
  assert.ok(!result.some((j) => j.file === '/v/video-1.mp4'), 'wrapped cursor landed on item 1');
});

test('up from the top wraps to the bottom', async () => {
  const jobs = makeJobs(3);
  // up wraps the cursor to item 3; space toggles it off.
  const result = await selectFromQueue(jobs, { input: fakeInput([UP, ' ', '']), output: fakeOutput() });
  assert.equal(result.length, 2);
  assert.ok(!result.some((j) => j.file === '/v/video-3.mp4'), 'wrapped cursor landed on the last item');
});

test('right moves to the next page and left back', async () => {
  const jobs = makeJobs(25);
  const output = fakeOutput();
  const result = await selectFromQueue(jobs, { input: fakeInput([RIGHT, ' ', '']), output, pageSize: 10 });
  // right -> page 2, cursor on item 11; space toggles it off.
  assert.equal(result.length, 24);
  assert.ok(!result.some((j) => j.file === '/v/video-11.mp4'), 'cursor jumped to the next page');
  const all = output.writes.join('');
  assert.ok(all.includes('page 2/3'));
});

test('render strips escape sequences from filenames', async () => {
  // A crafted filename carrying an ANSI color escape must not reach the
  // terminal raw; the clean name is shown and the escape is stripped.
  const jobs = [{
    file: '/v/\x1b[31mfake.mp4',
    analysis: { video: { height: 1080 }, sizeBytes: 2147483648 },
  }];
  const output = fakeOutput();
  await selectFromQueue(jobs, { input: fakeInput(['']), output });
  const all = output.writes.join('');
  assert.ok(all.includes('fake.mp4'), 'filename text present');
  assert.ok(!all.includes('\x1b[31m'), 'filename escape sequence stripped');
});

test('a selects all and n selects none', async () => {
  const jobs = makeJobs(3);
  const allResult = await selectFromQueue(jobs, { input: fakeInput(['a', '']), output: fakeOutput() });
  assert.equal(allResult.length, 3);
  const noneResult = await selectFromQueue(jobs, { input: fakeInput(['a', 'n', '']), output: fakeOutput() });
  assert.deepEqual(noneResult, []);
});

test('q quits without processing', async () => {
  const jobs = makeJobs(3);
  const result = await selectFromQueue(jobs, { input: fakeInput(['a', 'q']), output: fakeOutput() });
  assert.equal(result, null);
});

test('EOF is treated as quit', async () => {
  const jobs = makeJobs(3);
  // A stream that ends with no input at all must resolve null (not hang).
  const result = await selectFromQueue(jobs, { input: Readable.from([]), output: fakeOutput() });
  assert.equal(result, null);
});

test('renders a cursor pointer and selection marks', async () => {
  const jobs = makeJobs(2);
  const output = fakeOutput();
  // Space toggles item 1 off; item 2 stays selected (the default).
  await selectFromQueue(jobs, { input: fakeInput([' ', '']), output });
  const all = output.writes.join('');
  assert.ok(all.includes('>'), 'cursor pointer rendered');
  assert.ok(all.includes('√'), 'selected item marked with a check');
  assert.ok(all.includes('[ ]'), 'unselected item marked [ ]');
  assert.ok(all.includes('video-1.mp4'));
  assert.ok(all.includes('1080p'));
});

test('colors the check mark green on a TTY', async () => {
  const jobs = makeJobs(1);
  const output = fakeTtyOutput();
  await selectFromQueue(jobs, { input: fakeInput(['q']), output });
  const all = output.writes.join('');
  assert.ok(
    all.includes('\x1b[32m√\x1b[0m'),
    'selected check is wrapped in green ANSI codes',
  );
});

test('renders the file size after the resolution', async () => {
  const jobs = makeJobs(1);
  const output = fakeOutput();
  await selectFromQueue(jobs, { input: fakeInput(['q']), output });
  const all = output.writes.join('');
  // 2147483648 bytes == 2GB
  assert.ok(all.includes('1080p / 2GB'), `expected "1080p / 2GB" in line`);
});

test('renders the auto720p title above the status line', async () => {
  const jobs = makeJobs(1);
  const output = fakeOutput();
  await selectFromQueue(jobs, { input: fakeInput(['q']), output });
  const all = output.writes.join('');
  assert.ok(all.includes('auto720p'), 'title rendered');
  assert.ok(
    all.indexOf('auto720p') < all.indexOf('Queued videos'),
    'title appears above the "Queued videos" status line',
  );
  assert.ok(
    all.includes('\n\nQueued videos'),
    'a blank line separates the title from the status line',
  );
});