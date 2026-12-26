import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { selectFromQueue } from '../src/interactive.js';

function fakeInput(lines) {
  return Readable.from(lines.map((l) => `${l}\n`));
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

test('selectFromQueue returns all jobs when confirmed immediately', async () => {
  const jobs = makeJobs(3);
  const result = await selectFromQueue(jobs, { input: fakeInput(['y']), output: fakeOutput() });
  assert.equal(result.length, 3);
});

test('selectFromQueue toggles a job off by number', async () => {
  const jobs = makeJobs(3);
  const result = await selectFromQueue(jobs, { input: fakeInput(['2', 'y']), output: fakeOutput() });
  assert.equal(result.length, 2);
  assert.ok(!result.some((j) => j.file === '/v/video-2.mp4'));
  assert.ok(result.some((j) => j.file === '/v/video-1.mp4'));
});

test('selectFromQueue toggling the same number twice restores it', async () => {
  const jobs = makeJobs(3);
  const result = await selectFromQueue(jobs, { input: fakeInput(['1', '1', 'y']), output: fakeOutput() });
  assert.equal(result.length, 3);
});

test('selectFromQueue none deselects all, all reselects', async () => {
  const jobs = makeJobs(3);
  const result = await selectFromQueue(jobs, { input: fakeInput(['none', 'all', 'y']), output: fakeOutput() });
  assert.equal(result.length, 3);
});

test('selectFromQueue returns null on quit', async () => {
  const jobs = makeJobs(3);
  const result = await selectFromQueue(jobs, { input: fakeInput(['q']), output: fakeOutput() });
  assert.equal(result, null);
});

test('selectFromQueue treats EOF as quit', async () => {
  const jobs = makeJobs(3);
  // No confirming input: the stream ends, which must resolve null (not hang).
  const result = await selectFromQueue(jobs, { input: fakeInput([]), output: fakeOutput() });
  assert.equal(result, null);
});

test('selectFromQueue paginates and shows page navigation', async () => {
  const jobs = makeJobs(25);
  const output = fakeOutput();
  const result = await selectFromQueue(jobs, { input: fakeInput(['n', 'y']), output, pageSize: 10 });
  assert.equal(result.length, 25);
  const all = output.writes.join('');
  assert.ok(all.includes('page 1/3'), 'initial render should show page 1 of 3');
  assert.ok(all.includes('page 2/3'), 'after "n" should show page 2 of 3');
});

test('selectFromQueue renders items with toggle marks and names', async () => {
  const jobs = makeJobs(2);
  const output = fakeOutput();
  await selectFromQueue(jobs, { input: fakeInput(['y']), output });
  const all = output.writes.join('');
  assert.ok(all.includes('[x]'), 'selected items marked [x]');
  assert.ok(all.includes('video-1.mp4'));
  assert.ok(all.includes('video-2.mp4'));
  assert.ok(all.includes('1080p'));
});

test('selectFromQueue ignores out-of-range and unknown input', async () => {
  const jobs = makeJobs(2);
  // Out-of-range number, unknown command, then confirm: selection unchanged.
  const result = await selectFromQueue(jobs, { input: fakeInput(['99', 'blah', 'y']), output: fakeOutput() });
  assert.equal(result.length, 2);
});