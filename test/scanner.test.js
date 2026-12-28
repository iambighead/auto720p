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
  await fs.writeFile(path.join(root, 'e.mkv'), 'x'); // mkv input
  await fs.writeFile(path.join(root, 'f.MKV'), 'x'); // mkv, case-insensitive
  await fs.writeFile(path.join(root, 'g.mkv.265.mp4'), 'x'); // converted mkv output
  await fs.writeFile(path.join(root, 'i.mkv.265.mkv'), 'x'); // converted mkv-container output
  await fs.mkdir(path.join(root, 'sub'));
  await fs.writeFile(path.join(root, 'sub', 'e.mp4'), 'x');
  await fs.writeFile(path.join(root, 'sub', 'h.mkv'), 'x');
  await fs.mkdir(path.join(root, 'sub', 'nested'));
  await fs.writeFile(path.join(root, 'sub', 'nested', 'f.mp4'), 'x');
  await fs.symlink(path.join(root, 'a.mp4'), path.join(root, 'link.mp4'));
  return root;
}

test('scanMp4Files finds nested mp4 and mkv files, sorted', async () => {
  const root = await makeFixture();
  const files = await scanMp4Files(root);
  const names = files.map((f) => path.relative(root, f)).sort();
  assert.deepEqual(names, [
    path.join('a.mp4'),
    path.join('b.MP4'),
    path.join('e.mkv'),
    path.join('f.MKV'),
    path.join('sub', 'e.mp4'),
    path.join('sub', 'h.mkv'),
    path.join('sub', 'nested', 'f.mp4'),
  ]);
});

test('scanMp4Files skips .265.mp4, converted mkv output, non-video and symlinks', async () => {
  const root = await makeFixture();
  const files = await scanMp4Files(root);
  const names = files.map((f) => path.basename(f));
  assert.ok(!names.includes('d.265.mp4'), 'should skip already-converted mp4');
  assert.ok(!names.includes('g.mkv.265.mp4'), 'should skip already-converted mkv output');
  assert.ok(!names.includes('i.mkv.265.mkv'), 'should skip already-converted mkv-container output');
  assert.ok(!names.includes('c.txt'), 'should skip non-video');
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

test('scanMp4Files skips an excluded directory and everything beneath it', async () => {
  const root = await makeFixture();
  const files = await scanMp4Files(root, { exclude: [path.join(root, 'sub')] });
  const names = files.map((f) => path.relative(root, f)).sort();
  // sub/e.mp4 and sub/nested/f.mp4 must be gone; top-level mp4s remain.
  assert.deepEqual(names, ['a.mp4', 'b.MP4', 'e.mkv', 'f.MKV']);
});

test('scanMp4Files exclude does not over-match a sibling with a shared prefix', async () => {
  const root = await makeFixture();
  await fs.mkdir(path.join(root, 'subother'));
  await fs.writeFile(path.join(root, 'subother', 'g.mp4'), 'x');
  const files = await scanMp4Files(root, { exclude: [path.join(root, 'sub')] });
  const names = files.map((f) => path.basename(f));
  assert.ok(names.includes('g.mp4'), 'subother must not be excluded by "sub"');
  assert.ok(!names.includes('e.mp4'), 'sub must be excluded');
});

test('scanMp4Files supports multiple excluded directories', async () => {
  const root = await makeFixture();
  await fs.mkdir(path.join(root, 'other'));
  await fs.writeFile(path.join(root, 'other', 'h.mp4'), 'x');
  const files = await scanMp4Files(root, {
    exclude: [path.join(root, 'sub'), path.join(root, 'other')],
  });
  const names = files.map((f) => path.basename(f)).sort();
  assert.deepEqual(names, ['a.mp4', 'b.MP4', 'e.mkv', 'f.MKV']);
});

test('scanMp4Files returns nothing when the root itself is excluded', async () => {
  const root = await makeFixture();
  const files = await scanMp4Files(root, { exclude: [root] });
  assert.deepEqual(files, []);
});