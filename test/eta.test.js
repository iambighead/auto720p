import test from 'node:test';
import assert from 'node:assert/strict';
import { createEtaTracker, formatEta, formatDuration } from '../src/eta.js';

test('tracker returns null at or below the 2% threshold', () => {
  let t = 0;
  const tracker = createEtaTracker({ now: () => t });
  t = 0;
  assert.equal(tracker.update(0), null);
  assert.equal(tracker.update(0.01), null);
  assert.equal(tracker.update(0.02), null); // exactly 2% is not "after 2%"
});

test('tracker returns a millisecond ETA once past 2%', () => {
  let t = 0;
  const tracker = createEtaTracker({ now: () => t, windowMs: 10000 });
  t = 0;
  tracker.update(0);
  t = 1000;
  // Window rate: 0 -> 0.5 over 1000ms => 0.0005/ms. Remaining 0.5 => 1000ms.
  const eta = tracker.update(0.5);
  assert.equal(eta, 1000);
});

test('tracker adapts when the processing rate changes', () => {
  let t = 0;
  const tracker = createEtaTracker({ now: () => t, windowMs: 2000 });
  // Slow phase: 0 -> 0.05 over 5000ms.
  t = 0;
  tracker.update(0);
  t = 5000;
  const etaSlow = tracker.update(0.05);
  // Fast phase: 0.05 -> 0.20 over the next 1000ms (much faster).
  t = 6000;
  const etaFast = tracker.update(0.2);
  // The recent window now reflects the fast rate, so the ETA must drop.
  assert.ok(etaFast < etaSlow, `expected ETA to drop (${etaFast} < ${etaSlow})`);
});

test('tracker falls back to overall average when the window is too short', () => {
  let t = 0;
  const tracker = createEtaTracker({ now: () => t, windowMs: 100 });
  t = 0;
  tracker.update(0);
  // A single later sample: window trims the first, so only the overall
  // average (fraction / elapsed) is available.
  t = 4000;
  const eta = tracker.update(0.5);
  // Overall rate = 0.5 / 4000. Remaining 0.5 => 4000ms.
  assert.equal(eta, 4000);
});

test('tracker returns null when there is no usable rate', () => {
  let t = 0;
  const tracker = createEtaTracker({ now: () => t });
  t = 1000;
  // First sample only: elapsed is 0, so no rate can be derived yet.
  assert.equal(tracker.update(0.5), null);
});

test('tracker reset clears state', () => {
  let t = 0;
  const tracker = createEtaTracker({ now: () => t, windowMs: 10000 });
  t = 0;
  tracker.update(0);
  t = 1000;
  assert.ok(tracker.update(0.5) !== null);
  tracker.reset();
  // After reset, startTime is null again; a single sample yields no rate.
  t = 2000;
  assert.equal(tracker.update(0.5), null);
});

test('formatEta returns empty string for null/invalid/negative input', () => {
  assert.equal(formatEta(null), '');
  assert.equal(formatEta(undefined), '');
  assert.equal(formatEta(NaN), '');
  assert.equal(formatEta(Infinity), '');
  assert.equal(formatEta(-5), '');
});

test('formatEta renders under one minute', () => {
  assert.equal(formatEta(0), '<1 min left');
  assert.equal(formatEta(30 * 1000), '<1 min left');
});

test('formatEta renders compact minutes when under an hour', () => {
  assert.equal(formatEta(60 * 1000), '1 min left');
  assert.equal(formatEta(5 * 60 * 1000), '5 min left');
  assert.equal(formatEta(59 * 60 * 1000), '59 min left');
});

test('formatEta rolls over to hours and minutes at or above one hour', () => {
  assert.equal(formatEta(60 * 60 * 1000), '1h left');
  assert.equal(formatEta(65 * 60 * 1000), '1h 5m left');
  assert.equal(formatEta(70 * 60 * 1000), '1h 10m left');
  assert.equal(formatEta(2 * 60 * 60 * 1000 + 3 * 60 * 1000), '2h 3m left');
});

test('formatEta prefixes the elapsed time when given', () => {
  assert.equal(formatEta(8 * 60 * 1000, 12 * 60 * 1000), '12 min elapsed, 8 min left');
  assert.equal(formatEta(30 * 60 * 1000, 65 * 60 * 1000), '1h 5m elapsed, 30 min left');
  assert.equal(formatEta(8 * 60 * 1000, 30 * 1000), '<1 min elapsed, 8 min left');
});

test('formatEta ignores a missing or invalid elapsed time', () => {
  assert.equal(formatEta(5 * 60 * 1000, null), '5 min left');
  assert.equal(formatEta(5 * 60 * 1000, undefined), '5 min left');
  assert.equal(formatEta(5 * 60 * 1000, -1), '5 min left');
  assert.equal(formatEta(5 * 60 * 1000, NaN), '5 min left');
});

test('formatDuration renders the shared compact duration rule', () => {
  assert.equal(formatDuration(null), '');
  assert.equal(formatDuration(undefined), '');
  assert.equal(formatDuration(NaN), '');
  assert.equal(formatDuration(-5), '');
  assert.equal(formatDuration(0), '<1 min');
  assert.equal(formatDuration(30 * 1000), '<1 min');
  assert.equal(formatDuration(60 * 1000), '1 min');
  assert.equal(formatDuration(59 * 60 * 1000), '59 min');
  assert.equal(formatDuration(60 * 60 * 1000), '1h');
  assert.equal(formatDuration(70 * 60 * 1000), '1h 10m');
  assert.equal(formatDuration(2 * 60 * 60 * 1000), '2h');
});