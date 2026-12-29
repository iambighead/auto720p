import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { runWizard } from '../src/wizard.js';

// One "line" of input per question; an empty token means Enter (accept default).
function fakeInput(tokens) {
  return Readable.from([`${tokens.join('\n')}\n`]);
}

// A fake TTY stdin: a Readable that supports setRawMode so the wizard's
// single-keypress yes/no path (raw mode + keypress events) is exercised.
function fakeTtyInput() {
  const input = new Readable({ read() {} });
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = function (mode) { this.isRaw = mode; return this; };
  return input;
}

function fakeTtyOutput() {
  const writes = [];
  const output = new Writable({
    write(chunk, _enc, cb) { writes.push(String(chunk)); cb(); },
  });
  output.isTTY = true;
  output.columns = 80;
  return { output, writes };
}

function fakeOutput() {
  const writes = [];
  return {
    writes,
    isTTY: false,
    write(s) { writes.push(String(s)); return true; },
  };
}

// The config parseCliArgs produces when only --wizard was given (nothing else).
function baseConfig(overrides = {}) {
  return {
    help: false,
    version: false,
    wizard: true,
    folder: undefined,
    ffmpeg: 'ffmpeg',
    ffprobe: 'ffprobe',
    exclude: [],
    exRegex: [],
    minSize: null,
    interactive: false,
    remove: false,
    fullHd: false,
    mirror: false,
    debug: false,
    ...overrides,
  };
}

const CWD = '/base';

test('wizard asks every question and Enter accepts all defaults', async () => {
  const config = baseConfig();
  const output = fakeOutput();
  // 7 questions, all answered with Enter.
  await runWizard(config, { input: fakeInput(['', '', '', '', '', '', '']), output, cwd: CWD });

  assert.equal(config.folder, CWD, 'folder defaults to cwd');
  assert.equal(config.minSize, null, 'size defaults to none');
  assert.equal(config.fullHd, false);
  assert.equal(config.mirror, false);
  assert.equal(config.interactive, false);
  assert.equal(config.remove, false);
  assert.equal(config.debug, false);
});

test('wizard applies typed answers', async () => {
  const config = baseConfig();
  const output = fakeOutput();
  // folder, size, fullhd, mirror, interactive, remove, debug
  await runWizard(config, {
    input: fakeInput(['/videos', '2G', 'y', 'n', 'y', 'y', 'n']),
    output,
    cwd: CWD,
  });

  assert.equal(config.folder, '/videos');
  assert.equal(config.minSize, 2 * 1024 ** 3, '2G parsed to bytes');
  assert.equal(config.fullHd, true);
  assert.equal(config.mirror, false);
  assert.equal(config.interactive, true);
  assert.equal(config.remove, true);
  assert.equal(config.debug, false);
});

test('wizard skips questions for options already provided', async () => {
  // folder and debug are already set; the wizard must not ask about them.
  const config = baseConfig({ folder: '/given', debug: true });
  const output = fakeOutput();
  // Remaining questions: size, fullhd, mirror, interactive, remove (5 answers).
  await runWizard(config, {
    input: fakeInput(['500M', 'n', 'y', 'n', 'n']),
    output,
    cwd: CWD,
  });

  assert.equal(config.folder, '/given', 'provided folder is kept');
  assert.equal(config.debug, true, 'provided debug is kept');
  assert.equal(config.minSize, 500 * 1024 ** 2);
  assert.equal(config.fullHd, false);
  assert.equal(config.mirror, true);
  assert.equal(config.interactive, false);
  assert.equal(config.remove, false);
  // The folder prompt must not appear since folder was provided.
  assert.ok(!output.writes.join('').includes('Folder to scan'), 'folder question skipped');
});

test('wizard lists already-provided options as info lines before the questions', async () => {
  // folder and debug are provided; the list must still show (it is not gated
  // on --debug). Remaining questions: size, fullhd, mirror, interactive, remove
  // (5 answers). Each line uses the same canonical description as the --debug
  // switch list, differing only by the i prefix.
  const config = baseConfig({ folder: '/given', debug: true });
  const output = fakeOutput();
  await runWizard(config, {
    input: fakeInput(['', '', '', '', '']),
    output,
    cwd: CWD,
  });

  const all = output.writes.join('');
  // Provided options are listed as info lines (plain "i" on a non-TTY).
  assert.ok(all.includes('i scanning /given (--folder)'), 'folder listed as info line');
  assert.ok(all.includes('i debug output enabled (--debug)'), 'debug listed as info line');
  // The list precedes the first question asked.
  assert.ok(
    all.indexOf('i scanning /given (--folder)') < all.indexOf('Minimum file size'),
    'list precedes questions',
  );
  // A blank line separates the help line from the list, and the list from the
  // questions (newlines embedded in chunks, never standalone).
  assert.ok(
    all.includes('Enter keeps the default.\n\ni scanning /given (--folder)'),
    'blank line before the list',
  );
  assert.ok(all.includes('i debug output enabled (--debug)\n\n'), 'blank line after the list');
});

test('wizard omits the provided-options list when nothing is provided', async () => {
  const config = baseConfig();
  const output = fakeOutput();
  await runWizard(config, { input: fakeInput(['', '', '', '', '', '', '']), output, cwd: CWD });

  const all = output.writes.join('');
  // No info lines, and the help line is followed straight by the first question
  // (folder, since nothing is provided) with a single blank line between them.
  assert.ok(!all.includes('\ni '), 'no info lines');
  assert.ok(all.includes('Enter keeps the default.\n\nFolder to scan'), 'help line then blank then first question');
});

test('wizard re-asks on an invalid size', async () => {
  const config = baseConfig();
  const output = fakeOutput();
  // folder=Enter, size='abc' (invalid) then '500M', rest Enter.
  await runWizard(config, {
    input: fakeInput(['', 'abc', '500M', '', '', '', '', '']),
    output,
    cwd: CWD,
  });

  assert.equal(config.minSize, 500 * 1024 ** 2);
  assert.ok(output.writes.join('').includes('invalid size'), 'error message shown');
});

test('wizard re-asks on an invalid yes/no answer', async () => {
  const config = baseConfig();
  const output = fakeOutput();
  // folder=Enter, size=Enter, fullhd='maybe' (invalid) then 'y', rest Enter.
  await runWizard(config, {
    input: fakeInput(['', '', 'maybe', 'y', '', '', '', '']),
    output,
    cwd: CWD,
  });

  assert.equal(config.fullHd, true);
  assert.ok(output.writes.join('').includes('please answer y or n'), 'error message shown');
});

test('wizard falls back to defaults when stdin closes early', async () => {
  const config = baseConfig();
  const output = fakeOutput();
  // Only one answer (folder); the stream then closes — the rest default.
  await runWizard(config, { input: fakeInput(['/videos']), output, cwd: CWD });

  assert.equal(config.folder, '/videos');
  assert.equal(config.minSize, null);
  assert.equal(config.debug, false);
});

test('wizard shows an explanation and default for each question', async () => {
  const config = baseConfig();
  const output = fakeOutput();
  await runWizard(config, { input: fakeInput(['', '', '', '', '', '', '']), output, cwd: CWD });

  const all = output.writes.join('');
  assert.ok(all.startsWith('Wizard mode - Yes/No questions: press y or n. Enter keeps the default.\n'), 'help line is the first line');
  assert.ok(all.includes('Folder to scan'), 'folder question shown');
  assert.ok(all.includes(`[${CWD}]`), 'folder default shown');
  assert.ok(all.includes('Root folder to scan recursively'), 'folder explanation shown');
  assert.ok(all.includes('Minimum file size'), 'size question shown');
  assert.ok(all.includes('Full HD mode?'), 'fullhd question shown');
  assert.ok(all.includes('Mirror mode?'), 'mirror question shown');
  assert.ok(all.includes('Remove original files?'), 'remove question shown');
  assert.ok(all.includes('Debug output?'), 'debug question shown');
});

test('wizard yes/no questions answer with a single keypress on a TTY (no Enter)', async () => {
  // folder and size are already provided, so every remaining question is a
  // yes/no answered by a bare keypress.
  const config = baseConfig({ folder: '/given', minSize: 1024 });
  const input = fakeTtyInput();
  const { output, writes } = fakeTtyOutput();

  // One keypress per yes/no prompt, in order: fullhd, mirror, interactive,
  // remove, debug. Each is pushed when its prompt is drawn; the keypress is
  // decoded asynchronously, so it lands after askKey has attached its listener.
  const answers = ['y', 'n', 'y', 'n', 'n'];
  let idx = 0;
  const origWrite = output.write.bind(output);
  output.write = (chunk) => {
    const result = origWrite(chunk);
    if (String(chunk).endsWith('> ') && idx < answers.length) {
      const key = answers[idx++];
      process.nextTick(() => input.push(key));
    }
    return result;
  };

  await runWizard(config, { input, output, cwd: CWD });

  assert.equal(config.fullHd, true, 'y keypress answered yes');
  assert.equal(config.mirror, false, 'n keypress answered no');
  assert.equal(config.interactive, true);
  assert.equal(config.remove, false);
  assert.equal(config.debug, false);
  assert.equal(input.isRaw, false, 'raw mode is restored after the wizard');
  // After each bare keypress the wizard emits a newline so the next prompt
  // starts on a fresh line (raw mode has no auto-newline). The intro and
  // prompts embed their newlines in larger chunks, so standalone '\n' writes
  // come only from the yes/no answers — one per question.
  assert.equal(writes.filter((w) => w === '\n').length, answers.length,
    'a newline follows each yes/no keypress');
});

test('wizard yes/no Enter keypress on a TTY accepts the default', async () => {
  const config = baseConfig({ folder: '/given', minSize: 1024 });
  const input = fakeTtyInput();
  const { output } = fakeTtyOutput();

  // Answer every yes/no question with Enter (return keypress) -> all defaults.
  const origWrite = output.write.bind(output);
  output.write = (chunk) => {
    const result = origWrite(chunk);
    if (String(chunk).endsWith('> ')) process.nextTick(() => input.push('\r'));
    return result;
  };

  await runWizard(config, { input, output, cwd: CWD });

  assert.equal(config.fullHd, false, 'Enter accepts the default (no)');
  assert.equal(config.mirror, false);
  assert.equal(config.interactive, false);
  assert.equal(config.remove, false);
  assert.equal(config.debug, false);
});