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

test('parseCliArgs parses -w / --wizard', () => {
  assert.equal(parseCliArgs(['-w'], {}).wizard, true);
  assert.equal(parseCliArgs(['--wizard'], {}).wizard, true);
  assert.equal(parseCliArgs(['--folder', '/v'], {}).wizard, false);
});

test('parseCliArgs does not require --folder when --wizard is set', () => {
  const cfg = parseCliArgs(['-w'], {});
  assert.equal(cfg.wizard, true);
  assert.equal(cfg.folder, undefined, 'folder left for the wizard to ask');
});

test('parseCliArgs --wizard still accepts --folder alongside other switches', () => {
  const cfg = parseCliArgs(['-w', '--folder', '/v', '-d'], {});
  assert.equal(cfg.wizard, true);
  assert.equal(cfg.folder, '/v');
  assert.equal(cfg.debug, true);
});

test('parseCliArgs returns help flag', () => {
  const cfg = parseCliArgs(['--help'], {});
  assert.equal(cfg.help, true);
});

test('parseCliArgs returns version flag without requiring --folder', () => {
  assert.equal(parseCliArgs(['--version'], {}).version, true);
  assert.equal(parseCliArgs(['-v'], {}).version, true);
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

test('parseCliArgs parses -x / --exregex as a repeatable array', () => {
  const cfg = parseCliArgs(['--folder', '/v', '-x', '*.tmp', '--exregex', 'temp*'], {});
  assert.deepEqual(cfg.exRegex, ['*.tmp', 'temp*']);
});

test('parseCliArgs defaults exRegex to an empty array', () => {
  const cfg = parseCliArgs(['--folder', '/v'], {});
  assert.deepEqual(cfg.exRegex, []);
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

test('parseCliArgs parses -r / --remove', () => {
  assert.equal(parseCliArgs(['--folder', '/v', '-r'], {}).remove, true);
  assert.equal(parseCliArgs(['--folder', '/v', '--remove'], {}).remove, true);
  assert.equal(parseCliArgs(['--folder', '/v'], {}).remove, false);
});

test('parseCliArgs parses -fhd / --fullhd', () => {
  assert.equal(parseCliArgs(['--folder', '/v', '-fhd'], {}).fullHd, true);
  assert.equal(parseCliArgs(['--folder', '/v', '--fullhd'], {}).fullHd, true);
  assert.equal(parseCliArgs(['--folder', '/v'], {}).fullHd, false);
});

test('parseCliArgs parses -m / --mirror', () => {
  assert.equal(parseCliArgs(['--folder', '/v', '-m'], {}).mirror, true);
  assert.equal(parseCliArgs(['--folder', '/v', '--mirror'], {}).mirror, true);
  assert.equal(parseCliArgs(['--folder', '/v'], {}).mirror, false);
});

test('parseCliArgs parses -d / --debug', () => {
  assert.equal(parseCliArgs(['--folder', '/v', '-d'], {}).debug, true);
  assert.equal(parseCliArgs(['--folder', '/v', '--debug'], {}).debug, true);
  assert.equal(parseCliArgs(['--folder', '/v'], {}).debug, false);
});

test('parseCliArgs -fhd does not collide with -f (--folder)', () => {
  const cfg = parseCliArgs(['-fhd', '-f', '/videos'], {});
  assert.equal(cfg.folder, '/videos');
  assert.equal(cfg.fullHd, true);
});

test('parseCliArgs parses -s / --size into minSize bytes', () => {
  const GB = 1024 ** 3;
  const MB = 1024 ** 2;
  assert.equal(parseCliArgs(['--folder', '/v', '-s', '2G'], {}).minSize, 2 * GB);
  assert.equal(parseCliArgs(['--folder', '/v', '--size', '500M'], {}).minSize, 500 * MB);
  assert.equal(parseCliArgs(['--folder', '/v', '-s', '2g'], {}).minSize, 2 * GB);
});

test('parseCliArgs defaults minSize to null when --size is omitted', () => {
  assert.equal(parseCliArgs(['--folder', '/v'], {}).minSize, null);
});

test('parseCliArgs throws on an invalid --size value', () => {
  assert.throws(() => parseCliArgs(['--folder', '/v', '-s', 'bogus'], {}), (err) => {
    assert.ok(err instanceof CliError);
    assert.match(err.message, /invalid --size value/);
    return true;
  });
  assert.throws(() => parseCliArgs(['--folder', '/v', '-s', '2'], {}), CliError); // no unit
});

test('USAGE mentions all parameters', () => {
  assert.match(USAGE, /--wizard/);
  assert.match(USAGE, /--folder/);
  assert.match(USAGE, /--ffmpeg/);
  assert.match(USAGE, /--ffprobe/);
  assert.match(USAGE, /--exclude/);
  assert.match(USAGE, /--exregex/);
  assert.match(USAGE, /--size/);
  assert.match(USAGE, /--interactive/);
  assert.match(USAGE, /--remove/);
  assert.match(USAGE, /--fullhd/);
  assert.match(USAGE, /--mirror/);
  assert.match(USAGE, /--debug/);
  assert.match(USAGE, /--version/);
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