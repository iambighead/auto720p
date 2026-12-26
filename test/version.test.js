import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../src/version.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));

test('VERSION is a non-empty semver-like string', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test('package.json version is in sync with src/version.js', () => {
  assert.equal(readJson('package.json').version, VERSION);
});

test('package-lock.json version is in sync with src/version.js', () => {
  const lock = readJson('package-lock.json');
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[''].version, VERSION);
});