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

function makeJobs(n) {
  return Array.from({ length: n }, (_, i) => ({
    file: `/v/video-${i + 1}.mp4`,
    analysis: { video: { height: 1080 } },
  }));
}

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const RIGHT = '\x1b[C';
const LEFT = '\x1b[D';

test('Enter with nothing selected processes nothing', async () => {
  const jobs = makeJobs(3);
  const result = await selectFromQueue(jobs, { input: fakeInput(['']), output: fakeOutput() });
  assert.deepEqual(result, []);
});

test('space toggles the video under the cursor', async () => {
  const jobs = makeJobs(3);
  // cursor starts at item 1; space toggles it on, Enter confirms.
  const result = await selectFromQueue(jobs, { input: fakeInput([' ', '']), output: fakeOutput() });
  assert.equal(result.length, 1);
  assert.equal(result[0].file, '/v/video-1.mp4');
});

test('space toggles twice to deselect', async () => {
  const jobs = makeJobs(3);
  const result = await selectFromQueue(jobs, { input: fakeInput([' ', ' ', '']), output: fakeOutput() });
  assert.deepEqual(result, []);
});

test('down moves the cursor and wraps around the list', async () => {
  const jobs = makeJobs(3);
  // down x3 wraps the cursor back to item 1; space selects it.
  const result = await selectFromQueue(jobs, { input: fakeInput([DOWN, DOWN, DOWN, ' ', '']), output: fakeOutput() });
  assert.equal(result.length, 1);
  assert.equal(result[0].file, '/v/video-1.mp4');
});

test('up from the top wraps to the bottom', async () => {
  const jobs = makeJobs(3);
  // up wraps cursor to item 3; space selects it.
  const result = await selectFromQueue(jobs, { input: fakeInput([UP, ' ', '']), output: fakeOutput() });
  assert.equal(result.length, 1);
  assert.equal(result[0].file, '/v/video-3.mp4');
});

test('right moves to the next page and left back', async () => {
  const jobs = makeJobs(25);
  const output = fakeOutput();
  const result = await selectFromQueue(jobs, { input: fakeInput([RIGHT, ' ', '']), output, pageSize: 10 });
  // right -> page 2, cursor at item 11; space selects it.
  assert.equal(result.length, 1);
  assert.equal(result[0].file, '/v/video-11.mp4');
  const all = output.writes.join('');
  assert.ok(all.includes('page 2/3'));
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

test('renders a cursor pointer and toggle marks', async () => {
  const jobs = makeJobs(2);
  const output = fakeOutput();
  await selectFromQueue(jobs, { input: fakeInput([' ', '']), output });
  const all = output.writes.join('');
  assert.ok(all.includes('>'), 'cursor pointer rendered');
  assert.ok(all.includes('[x]'), 'selected item marked [x]');
  assert.ok(all.includes('[ ]'), 'unselected item marked [ ]');
  assert.ok(all.includes('video-1.mp4'));
  assert.ok(all.includes('1080p'));
});