import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../src/queue.js';

test('queue processes jobs in insertion order', async () => {
  const q = createQueue();
  q.add('a');
  q.add('b');
  q.add('c');
  const order = [];
  await q.process(async (job) => { order.push(job); });
  assert.deepEqual(order, ['a', 'b', 'c']);
});

test('queue processes one job at a time', async () => {
  const q = createQueue();
  for (const j of ['a', 'b', 'c']) q.add(j);
  let concurrent = 0;
  let maxConcurrent = 0;
  await q.process(async () => {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    await new Promise((r) => setTimeout(r, 5));
    concurrent -= 1;
  });
  assert.equal(maxConcurrent, 1);
});

test('queue records failures and continues', async () => {
  const q = createQueue();
  q.add('ok1');
  q.add('bad');
  q.add('ok2');
  const results = await q.process(async (job) => {
    if (job === 'bad') throw new Error('boom');
    return job;
  });
  assert.equal(results.length, 3);
  assert.equal(results[0].status, 'done');
  assert.equal(results[1].status, 'failed');
  assert.equal(results[1].error.message, 'boom');
  assert.equal(results[2].status, 'done');
});

test('queue with no jobs calls handler zero times', async () => {
  const q = createQueue();
  let calls = 0;
  const results = await q.process(async () => { calls += 1; });
  assert.equal(calls, 0);
  assert.deepEqual(results, []);
});

test('queue size reflects pending jobs', async () => {
  const q = createQueue();
  q.add('a');
  q.add('b');
  assert.equal(q.size, 2);
  await q.process(async () => {});
  assert.equal(q.size, 0);
});