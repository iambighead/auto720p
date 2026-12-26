import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes } from '../src/format.js';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

test('formatBytes renders gigabytes with one decimal', () => {
  assert.equal(formatBytes(2.3 * GB), '2.3GB');
});

test('formatBytes drops a trailing .0', () => {
  assert.equal(formatBytes(2 * GB), '2GB');
  assert.equal(formatBytes(54 * MB), '54MB');
});

test('formatBytes scales across units', () => {
  assert.equal(formatBytes(500), '500B');
  assert.equal(formatBytes(2048), '2KB');
  assert.equal(formatBytes(5 * MB), '5MB');
  assert.equal(formatBytes(3 * GB), '3GB');
});

test('formatBytes returns null for missing or invalid input', () => {
  assert.equal(formatBytes(null), null);
  assert.equal(formatBytes(undefined), null);
  assert.equal(formatBytes(-5), null);
  assert.equal(formatBytes(Number.NaN), null);
});