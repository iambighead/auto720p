import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, parseSize, formatSizeDetail } from '../src/format.js';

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

test('parseSize converts G and M suffixes to bytes', () => {
  assert.equal(parseSize('2G'), 2 * GB);
  assert.equal(parseSize('500M'), 500 * MB);
  assert.equal(parseSize('1G'), GB);
});

test('parseSize is case-insensitive and tolerates a space before the unit', () => {
  assert.equal(parseSize('2g'), 2 * GB);
  assert.equal(parseSize('500m'), 500 * MB);
  assert.equal(parseSize('2 G'), 2 * GB);
  assert.equal(parseSize('  500M  '), 500 * MB);
});

test('parseSize supports fractional values', () => {
  assert.equal(parseSize('2.5G'), 2.5 * GB);
  assert.equal(parseSize('0.5M'), 0.5 * MB);
});

test('parseSize returns null for invalid input', () => {
  assert.equal(parseSize(''), null);
  assert.equal(parseSize('2'), null); // no unit
  assert.equal(parseSize('G'), null); // no number
  assert.equal(parseSize('2X'), null); // unknown unit
  assert.equal(parseSize('abc'), null);
  assert.equal(parseSize(null), null);
  assert.equal(parseSize(undefined), null);
  assert.equal(parseSize(-1), null);
});

test('formatSizeDetail shows old -> new when both sizes are known', () => {
  assert.equal(formatSizeDetail(10 * GB, 2.5 * GB), '(10GB -> 2.5GB)');
});

test('formatSizeDetail shows only the old size when the new size is missing', () => {
  assert.equal(formatSizeDetail(5 * GB, null), '(5GB)');
  assert.equal(formatSizeDetail(5 * GB, undefined), '(5GB)');
});

test('formatSizeDetail returns empty when the old size is unknown', () => {
  assert.equal(formatSizeDetail(null, null), '');
  assert.equal(formatSizeDetail(null, 5 * GB), '');
});

test('formatSizeDetail highlights the new size in red when it is bigger', () => {
  const color = (name, text) => `[${name}:${text}]`;
  // new (2.5GB) > old (1GB) -> the new size is colored red.
  assert.equal(formatSizeDetail(1 * GB, 2.5 * GB, color), '(1GB -> [red:2.5GB])');
  // new (500MB) < old (10GB) -> no coloring.
  assert.equal(formatSizeDetail(10 * GB, 500 * MB, color), '(10GB -> 500MB)');
  // equal sizes -> no coloring (only strictly bigger is highlighted).
  assert.equal(formatSizeDetail(1 * GB, 1 * GB, color), '(1GB -> 1GB)');
});