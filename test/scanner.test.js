import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanMp4Files } from '../src/scanner.js';

async function makeFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'auto720p-scan-'));
  await fs.writeFile(path.join(root, 'a.mp4'), 'x');
  await fs.writeFile(path.join(root, 'b.MP4'), 'x');
  await fs.writeFile(path.join(root, 'c.txt'), 'x');
  await fs.writeFile(path.join(root, 'd.265.mp4'), 'x'); // already converted
  await fs.mkdir(path.join(root, 'sub'));
  await fs.writeFile(path.join(root, 'sub', 'e.mp4'), 'x');
  await fs.mkdir(path.join(root, 'sub', 'nested'));
  await fs.writeFile(path.join(root, 'sub', 'nested', 'f.mp4'), 'x');
  await fs.symlink(path.join(root, 'a.mp4'), path.join(root, 'link.mp4'));
  return root;
}

test('scanMp4Files finds nested mp4 files, sorted', async () => {
  const root = await makeFixture();
  const files = await scanMp4Files(root);
  const names = files.map((f) => path.relative(root, f)).sort();
  assert.deepEqual(names, [
    path.join('a.mp4'),
    path.join('b.MP4'),
    path.join('sub', 'e.mp4'),
    path.join('sub', 'nested', 'f.mp4'),
  ]);
});

test('scanMp4Files skips .265.mp4 and non-mp4 and symlinks', async () => {
  const root = await makeFixture();
  const files = await scanMp4Files(root);
  const names = files.map((f) => path.basename(f));
  assert.ok(!names.includes('d.265.mp4'), 'should skip already-converted');
  assert.ok(!names.includes('c.txt'), 'should skip non-mp4');
  assert.ok(!names.includes('link.mp4'), 'should skip symlink');
});

test('scanMp4Files returns empty array for empty dir', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'auto720p-empty-'));
  const files = await scanMp4Files(root);
  assert.deepEqual(files, []);
});

test('scanMp4Files uses injected readdir', async () => {
  const calls = [];
  const fakeReaddir = async (dir, opts) => {
    calls.push(dir);
    if (dir === '/root') {
      return [
        { name: 'v.mp4', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false },
        { name: 'sub', isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false },
      ];
    }
    return [{ name: 'w.mp4', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false }];
  };
  const files = await scanMp4Files('/root', { readdir: fakeReaddir });
  assert.equal(files.length, 2);
  assert.ok(calls.includes('/root/sub'));
});