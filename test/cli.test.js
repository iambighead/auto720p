import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCliArgs, validateFolder, CliError, USAGE } from '../src/cli.js';

test('parseCliArgs parses all three params from argv', () => {
  const cfg = parseCliArgs(['--folder', '/videos', '--ffmpeg', '/usr/bin/ffmpeg', '--ffprobe', '/usr/bin/ffprobe'], {});
  assert.equal(cfg.folder, '/videos');
  assert.equal(cfg.ffmpeg, '/usr/bin/ffmpeg');
  assert.equal(cfg.ffprobe, '/usr/bin/ffprobe');
  assert.equal(cfg.help, false);
});

test('parseCliArgs supports -f short flag', () => {
  const cfg = parseCliArgs(['-f', '/videos'], {});
  assert.equal(cfg.folder, '/videos');
});

test('parseCliArgs falls back to env vars', () => {
  const cfg = parseCliArgs([], {
    AUTO720P_FOLDER: '/env-folder',
    AUTO720P_FFMPEG: '/env-ffmpeg',
    AUTO720P_FFPROBE: '/env-ffprobe',
  });
  assert.equal(cfg.folder, '/env-folder');
  assert.equal(cfg.ffmpeg, '/env-ffmpeg');
  assert.equal(cfg.ffprobe, '/env-ffprobe');
});

test('parseCliArgs CLI wins over env', () => {
  const cfg = parseCliArgs(['--folder', '/cli'], { AUTO720P_FOLDER: '/env' });
  assert.equal(cfg.folder, '/cli');
});

test('parseCliArgs applies defaults when neither argv nor env', () => {
  const cfg = parseCliArgs(['--folder', '/videos'], {});
  assert.equal(cfg.ffmpeg, 'ffmpeg');
  assert.equal(cfg.ffprobe, 'ffprobe');
});

test('parseCliArgs throws on missing --folder', () => {
  assert.throws(() => parseCliArgs([], {}), (err) => {
    assert.ok(err instanceof CliError);
    assert.match(err.message, /missing required parameter: --folder/);
    assert.match(err.message, /Usage:/);
    return true;
  });
});

test('parseCliArgs throws on unknown parameter', () => {
  assert.throws(() => parseCliArgs(['--folder', '/v', '--bogus'], {}), CliError);
});

test('parseCliArgs returns help flag', () => {
  const cfg = parseCliArgs(['--help'], {});
  assert.equal(cfg.help, true);
});

test('parseCliArgs parses --exclude as a repeatable array', () => {
  const cfg = parseCliArgs(['--folder', '/v', '--exclude', '/a', '--exclude', '/b'], {});
  assert.deepEqual(cfg.exclude, ['/a', '/b']);
});

test('parseCliArgs resolves relative --exclude against cwd', () => {
  const cfg = parseCliArgs(['--folder', '/v', '--exclude', 'rel/dir'], {}, '/base');
  assert.deepEqual(cfg.exclude, ['/base/rel/dir']);
});

test('parseCliArgs keeps absolute --exclude unchanged regardless of cwd', () => {
  const cfg = parseCliArgs(['--folder', '/v', '--exclude', '/abs/dir'], {}, '/base');
  assert.deepEqual(cfg.exclude, ['/abs/dir']);
});

test('parseCliArgs defaults exclude to an empty array', () => {
  const cfg = parseCliArgs(['--folder', '/v'], {});
  assert.deepEqual(cfg.exclude, []);
});

test('parseCliArgs parses -i / --interactive', () => {
  assert.equal(parseCliArgs(['--folder', '/v', '-i'], {}).interactive, true);
  assert.equal(parseCliArgs(['--folder', '/v', '--interactive'], {}).interactive, true);
  assert.equal(parseCliArgs(['--folder', '/v'], {}).interactive, false);
});

test('parseCliArgs parses -k / --keep', () => {
  assert.equal(parseCliArgs(['--folder', '/v', '-k'], {}).keep, true);
  assert.equal(parseCliArgs(['--folder', '/v', '--keep'], {}).keep, true);
  assert.equal(parseCliArgs(['--folder', '/v'], {}).keep, false);
});

test('USAGE mentions all parameters', () => {
  assert.match(USAGE, /--folder/);
  assert.match(USAGE, /--ffmpeg/);
  assert.match(USAGE, /--ffprobe/);
  assert.match(USAGE, /--exclude/);
  assert.match(USAGE, /--interactive/);
  assert.match(USAGE, /--keep/);
});

test('validateFolder accepts a directory', async () => {
  const stat = async () => ({ isDirectory: () => true });
  await validateFolder('/ok', { stat }); // no throw
});

test('validateFolder rejects a file', async () => {
  const stat = async () => ({ isDirectory: () => false });
  await assert.rejects(() => validateFolder('/file', { stat }), /not a directory/);
});

test('validateFolder rejects a missing folder', async () => {
  const stat = async () => { throw new Error('ENOENT'); };
  await assert.rejects(() => validateFolder('/nope', { stat }), /folder not found/);
});