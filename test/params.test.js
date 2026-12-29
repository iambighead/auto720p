import test from 'node:test';
import assert from 'node:assert/strict';
import { describeParam } from '../src/params.js';

// A minimal config; each test overrides only the keys it cares about.
function baseConfig(overrides = {}) {
  return {
    folder: undefined,
    minSize: null,
    fullHd: false,
    mirror: false,
    exRegex: [],
    remove: false,
    interactive: false,
    debug: false,
    ...overrides,
  };
}

test('describeParam renders the folder with its flag', () => {
  assert.equal(
    describeParam('folder', baseConfig({ folder: '/videos' })),
    'scanning /videos (--folder)',
  );
});

test('describeParam renders the min size in human-readable bytes', () => {
  assert.equal(
    describeParam('minSize', baseConfig({ minSize: 500 * 1024 ** 2 })),
    'files below 500MB are ignored (--size)',
  );
});

test('describeParam renders fullhd using the 1080p threshold', () => {
  assert.equal(
    describeParam('fullHd', baseConfig({ fullHd: true })),
    'selecting > 1080p video and transcode to 1080p (--fullhd)',
  );
});

test('describeParam renders mirror using the 720p threshold when fullhd is off', () => {
  assert.equal(
    describeParam('mirror', baseConfig({ mirror: true })),
    'mirror mode: re-encoding at the original resolution (H.265 + MP3 only, no downscaling), selecting videos at or above 720p (--mirror)',
  );
});

test('describeParam renders mirror using the 1080p threshold when fullhd is on', () => {
  assert.equal(
    describeParam('mirror', baseConfig({ mirror: true, fullHd: true })),
    'mirror mode: re-encoding at the original resolution (H.265 + MP3 only, no downscaling), selecting videos at or above 1080p (--mirror)',
  );
});

test('describeParam joins the exregex patterns', () => {
  assert.equal(
    describeParam('exRegex', baseConfig({ exRegex: ['*.tmp', 'temp*'] })),
    'excluding names matching: *.tmp, temp* (--exregex)',
  );
});

test('describeParam renders the boolean switches', () => {
  assert.equal(
    describeParam('remove', baseConfig({ remove: true })),
    'original files will be removed after conversion (--remove)',
  );
  assert.equal(
    describeParam('interactive', baseConfig({ interactive: true })),
    'interactive mode: choose which videos to process after scanning (--interactive)',
  );
  assert.equal(
    describeParam('debug', baseConfig({ debug: true })),
    'debug output enabled (--debug)',
  );
});

test('describeParam returns an empty string for an unknown key', () => {
  assert.equal(describeParam('nope', baseConfig()), '');
});