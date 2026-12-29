import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { run } from '../src/run.js';
import { chooseLookahead } from '../src/vram.js';

function fakeUi() {
  const events = [];
  return {
    events,
    title: (t) => events.push(['title', t]),
    info: (t) => events.push(['info', t]),
    debug: (t) => events.push(['debug', t]),
    blank: () => events.push(['blank']),
    result: (num, total, ok, label, detail) => events.push(['result', num, total, ok, label, detail]),
    startSpinner: (t) => events.push(['spin-start', t]),
    stopSpinner: () => events.push(['spin-stop']),
    spinnerToInfo: (t) => events.push(['spin-info', t]),
    status: (label, state, detail) => events.push(['status', label, state, detail]),
    progress: (label, f, eta) => events.push(['progress', label, f, eta]),
    progressIndeterminate: (label) => events.push(['progress-indeterminate', label]),
    spinnerProgress: (f) => events.push(['spinner-progress', f]),
    progressDone: () => events.push(['progress-done']),
    summary: (counts) => events.push(['summary', counts]),
  };
}

function fakeReaddir(files) {
  return async () => files.map((f) => ({
    name: path.basename(f),
    isFile: () => true,
    isDirectory: () => false,
    isSymbolicLink: () => false,
  }));
}

/**
 * readdir fake that simulates a directory tree. `tree` maps an absolute
 * directory path to the child names it contains; a name is a directory when
 * it is itself a key in `tree`, otherwise a file.
 */
function treeReaddir(tree) {
  return async (dir) => (tree[dir] ?? []).map((name) => {
    const full = path.join(dir, name);
    const isDir = Boolean(tree[full]);
    return {
      name,
      isFile: () => !isDir,
      isDirectory: () => isDir,
      isSymbolicLink: () => false,
    };
  });
}

/**
 * Dispatching fake spawn: routes by argv to ffprobe, decode check, or
 * conversion.
 */
function createRunSpawn({
  heights = {},
  decodeOk = true,
  decodeProgress = null,
  convertOk = true,
  audioCodec = 'aac',
  subtitleCodec = null,
  nvencConvertFails = false,
  size = '2147483648',
  duration = '10.0',
  // Raw stdout the conversion child emits; defaults to a 0.5 -> 1.0 sweep.
  // Overridable so a test can drive several progress samples (e.g. to exercise
  // the elapsed/ETA readout, which needs more than one sample past 2%).
  convertProgress = 'out_time_ms=5000000\nprogress=continue\nout_time_ms=10000000\nprogress=end\n',
  freeVramMib = undefined,
} = {}) {
  const calls = [];
  function spawn(cmd, args) {
    calls.push({ cmd, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.resume = () => {};
    queueMicrotask(() => {
      const joined = args.join(' ');
      // nvidia-smi free-VRAM query: report freeVramMib, or fail when unset
      // (simulates nvidia-smi being unavailable so lookahead stays at default).
      if (joined.includes('--query-gpu=memory.free')) {
        if (freeVramMib != null) {
          child.stdout.emit('data', Buffer.from(`${freeVramMib}\n`));
          child.emit('close', 0);
        } else {
          child.emit('close', 1);
        }
        return;
      }
      if (joined.includes('-show_entries')) {
        const file = args[args.length - 1];
        const height = heights[path.basename(file)] ?? 1080;
        const streams = [
          { index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height, pix_fmt: 'yuv420p' },
          { index: 1, codec_type: 'audio', codec_name: audioCodec, channels: 2, sample_rate: '48000' },
        ];
        if (subtitleCodec) {
          streams.push({ index: 2, codec_type: 'subtitle', codec_name: subtitleCodec });
        }
        const json = JSON.stringify({
          streams,
          format: { duration, size },
        });
        child.stdout.emit('data', Buffer.from(json));
        child.emit('close', 0);
        return;
      }
      if (joined.includes('-f null')) {
        if (decodeProgress) child.stdout.emit('data', Buffer.from(decodeProgress));
        if (!decodeOk) child.stderr.emit('data', Buffer.from('corrupt data'));
        child.emit('close', decodeOk ? 0 : 1);
        return;
      }
      // conversion
      const isNvenc = joined.includes('hevc_nvenc');
      const succeed = convertOk && !(nvencConvertFails && isNvenc);
      if (succeed) {
        child.stdout.emit('data', Buffer.from(convertProgress));
        child.emit('close', 0);
      } else {
        child.stderr.emit('data', Buffer.from('encode error'));
        child.emit('close', 1);
      }
    });
    return child;
  }
  spawn.calls = calls;
  return spawn;
}

function statFactory() {
  return async (p) => ({ size: p.endsWith('.265.mp4') ? 500 : 1000 });
}

const config = { folder: '/v', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

test('run converts >720p, skips <=720p, and deletes the original with --remove', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080, 'small.mp4': 480 } });

  const result = await run({ ...config, remove: true }, {
    readdir: fakeReaddir(['/v/big.mp4', '/v/small.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(unlinked, ['/v/big.mp4']);

  // conversion used the assumed NVENC encoder
  const convertCall = spawn.calls.find((c) => c.args.join(' ').includes('hevc_nvenc'));
  assert.ok(convertCall, 'expected an hevc_nvenc conversion call');
});

test('run preserves bitmap subtitles by muxing to MKV and deletes the original', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mkv': 1080 }, subtitleCodec: 'hdmv_pgs_subtitle' });

  const result = await run({ ...config, remove: true }, {
    readdir: fakeReaddir(['/v/big.mkv']),
    spawn,
    // The .265.mkv output counts as "smaller" so the size check passes.
    stat: async (p) => ({ size: p.endsWith('.265.mkv') ? 500 : 1000 }),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.deepEqual(unlinked, ['/v/big.mkv'], 'original deleted after verify');

  const convertCall = spawn.calls.find((c) => c.args.join(' ').includes('hevc_nvenc'));
  assert.ok(convertCall, 'expected an hevc_nvenc conversion call');
  const joined = convertCall.args.join(' ');
  assert.ok(joined.includes('-map 0:s?'), 'subtitle streams are mapped');
  assert.ok(joined.includes('-c:s copy'), 'bitmap subs are copied verbatim into MKV');
  assert.ok(!joined.includes('-sn'), 'subtitles must not be dropped');
  assert.ok(joined.includes('-f matroska'), 'bitmap subs force the MKV muxer');
  assert.ok(joined.includes('/v/big.mkv.265.mkv'), 'output path uses the .265.mkv suffix');
});

test('run keeps text subtitles in MP4 via mov_text when the source is MP4', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, subtitleCodec: 'subrip' });

  const result = await run({ ...config, remove: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.deepEqual(unlinked, ['/v/big.mp4']);

  const convertCall = spawn.calls.find((c) => c.args.join(' ').includes('hevc_nvenc'));
  const joined = convertCall.args.join(' ');
  assert.ok(joined.includes('-map 0:s?'), 'subtitle streams are mapped');
  assert.ok(joined.includes('-c:s mov_text'), 'text subs convert to MP4-native mov_text');
  assert.ok(joined.includes('-f mp4'), 'an MP4 source with text-only subs stays in the MP4 muxer');
  assert.ok(joined.includes('/v/big.mp4.265.mp4'), 'output path keeps the .265.mp4 suffix');
});

test('run keeps an MKV source in MKV with subtitles passed through', async () => {
  const ui = fakeUi();
  const unlinked = [];
  // An MKV source with styled ASS subs: the output stays MKV and the subs
  // are copied verbatim so the ASS styling survives.
  const spawn = createRunSpawn({ heights: { 'big.mkv': 1080 }, subtitleCodec: 'ass' });

  const result = await run({ ...config, remove: true }, {
    readdir: fakeReaddir(['/v/big.mkv']),
    spawn,
    stat: async (p) => ({ size: p.endsWith('.265.mkv') ? 500 : 1000 }),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.deepEqual(unlinked, ['/v/big.mkv']);

  const convertCall = spawn.calls.find((c) => c.args.join(' ').includes('hevc_nvenc'));
  const joined = convertCall.args.join(' ');
  assert.ok(joined.includes('-map 0:s?'), 'subtitle streams are mapped');
  assert.ok(joined.includes('-c:s copy'), 'MKV source: subs pass through verbatim (ASS styling kept)');
  assert.ok(joined.includes('-f matroska'), 'an MKV source stays in the MKV muxer');
  assert.ok(joined.includes('/v/big.mkv.265.mkv'), 'output path uses the .265.mkv suffix');
});

test('run scan shows the file size after the resolution', async () => {
  const ui = fakeUi();
  // 2147483648 bytes == 2GB
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080, 'small.mp4': 480 } });

  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4', '/v/small.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });

  const queued = ui.events.find((e) => e[0] === 'status' && e[1] === 'big.mp4' && e[2] === 'queued');
  const plain = ui.events.find((e) => e[0] === 'status' && e[1] === 'small.mp4' && e[2] === 'plain');
  assert.equal(queued[3], '1080p / 2GB');
  assert.equal(plain[3], '480p / 2GB');
});

test('run prefixes progress with job counter (current / total - filename)', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 1080, 'b.mp4': 1080 } });
  await run(config, {
    readdir: fakeReaddir(['/v/a.mp4', '/v/b.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const labels = ui.events.filter((e) => e[0] === 'progress').map((e) => e[1]);
  assert.ok(labels.includes('1 / 2 - a.mp4'), `expected "1 / 2 - a.mp4", got ${JSON.stringify(labels)}`);
  assert.ok(labels.includes('2 / 2 - b.mp4'), `expected "2 / 2 - b.mp4", got ${JSON.stringify(labels)}`);
});

test('run shows indeterminate progress when the duration is unknown', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, duration: '0' });
  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(result.converted, 1, 'conversion still succeeds');
  // An activity indicator is shown, and no determinate bar/ETA is produced
  // (there is no total duration to compute a fraction from).
  const indeterminate = ui.events.filter((e) => e[0] === 'progress-indeterminate');
  assert.ok(indeterminate.length >= 1, 'indeterminate indicator shown');
  assert.ok(
    !ui.events.some((e) => e[0] === 'progress'),
    'no determinate progress bar without a duration',
  );
});

test('run draws the job line at start even when the conversion child is silent', async () => {
  const ui = fakeUi();
  // The conversion child emits NO stdout at all (like a corrupt file that spins
  // in a decode-error loop) and just exits 0. The job line (filename) must
  // still be drawn the moment the child spawns, not only when progress lands.
  const spawn = function (cmd, args) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.resume = () => {};
    const joined = args.join(' ');
    queueMicrotask(() => {
      if (joined.includes('--query-gpu=memory.free')) { child.emit('close', 1); return; }
      if (joined.includes('-show_entries')) {
        const json = JSON.stringify({
          streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 }],
          format: { duration: '10.0', size: '2147483648' },
        });
        child.stdout.emit('data', Buffer.from(json));
        child.emit('close', 0);
        return;
      }
      if (joined.includes('-f null')) { child.emit('close', 0); return; }
      // conversion: stay completely silent, then exit 0
      child.emit('close', 0);
    });
    return child;
  };

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });

  assert.equal(result.converted, 1, 'the silent child still exits 0');
  const indeterminate = ui.events.filter((e) => e[0] === 'progress-indeterminate');
  assert.ok(
    indeterminate.some((e) => e[1] === '1 / 1 - big.mp4'),
    `job line drawn at start with the job label, got ${JSON.stringify(indeterminate)}`,
  );
  // The job line must be drawn BEFORE the conversion finishes: the indeterminate
  // draw precedes the final progress-done that closes the job.
  const startIdx = ui.events.findIndex((e) => e[0] === 'progress-indeterminate');
  const doneIdx = ui.events.findIndex((e) => e[0] === 'progress-done');
  assert.ok(startIdx >= 0 && doneIdx >= 0 && startIdx < doneIdx, 'job line drawn before the job closes');
});

test('run shows a percentage on the verifying spinner when the duration is known', async () => {
  const ui = fakeUi();
  // 5s of a 10s source decoded: the first fraction is 50%, the clean exit
  // completes the line to 100%.
  const spawn = createRunSpawn({
    heights: { 'big.mp4': 1080 },
    decodeProgress: 'out_time_ms=5000000\nprogress=end\n',
  });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });

  assert.equal(result.converted, 1);
  const spinStart = ui.events.findIndex((e) => e[0] === 'spin-start' && e[1].startsWith('verifying'));
  assert.ok(spinStart >= 0, 'spinner starts for verification');
  assert.ok(ui.events[spinStart][1].includes('big.mp4.265.mp4'), 'the spinner names the output file');
  const after = ui.events.slice(spinStart + 1);
  const fractions = after.filter((e) => e[0] === 'spinner-progress').map((e) => e[1]);
  assert.deepEqual(fractions, [0.5, 1], '50% while decoding, then completes to 100%');
  const spinStop = after.findIndex((e) => e[0] === 'spin-stop');
  assert.ok(spinStop >= 0, 'the spinner stops when verification ends');
});

test('run keeps the plain verifying spinner when progress is unavailable', async () => {
  const ui = fakeUi();
  // Duration unknown (the probe reports 0): no fraction can be computed, so
  // the spinner must keep spinning for the whole verification with no suffix.
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, duration: '0' });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });

  assert.equal(result.converted, 1);
  const spinStart = ui.events.findIndex((e) => e[0] === 'spin-start' && e[1].startsWith('verifying'));
  assert.ok(spinStart >= 0, 'spinner starts for verification');
  const pct = ui.events.findIndex((e) => e[0] === 'spinner-progress');
  assert.equal(pct, -1, 'no percentage suffix without progress info');
});

test('run retries with libx265 when NVENC conversion fails at runtime', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({
    heights: { 'big.mp4': 1080 },
    nvencConvertFails: true,
  });

  const result = await run({ ...config, remove: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(unlinked, ['/v/big.mp4']);

  const isConvert = (c) => !c.args.join(' ').includes('-encoders');
  const nvencAttempts = spawn.calls.filter((c) => isConvert(c) && c.args.join(' ').includes('hevc_nvenc'));
  const x265Attempts = spawn.calls.filter((c) => isConvert(c) && c.args.join(' ').includes('libx265'));
  assert.equal(nvencAttempts.length, 1, 'one failed NVENC attempt');
  assert.equal(x265Attempts.length, 1, 'one libx265 retry');
});

test('run keeps original when conversion fails', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, convertOk: false });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 1);
  assert.deepEqual(unlinked, []);
  assert.match(result.failures[0].error, /ffmpeg failed/);
});

test('run keeps original when verification fails', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, decodeOk: false });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 1);
  assert.deepEqual(unlinked, []);
  assert.match(result.failures[0].error, /verification failed/);
});

test('run refuses to convert when the output path is a symlink', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    // The output path already exists and is a symlink planted by another party:
    // ffmpeg (-y) would write through it, so the job must be refused. The input
    // is a regular file; only the output (.265.mp4) is the planted symlink.
    lstat: async (p) => (p.endsWith('.265.mp4')
      ? { isSymbolicLink: () => true, isFile: () => false }
      : { isSymbolicLink: () => false, isFile: () => true }),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 1);
  assert.deepEqual(unlinked, [], 'the original is never deleted');
  assert.match(result.failures[0].error, /symlink/);
  // A failed result line is still printed for the job.
  const results = ui.events.filter((e) => e[0] === 'result');
  assert.equal(results.length, 1);
  assert.equal(results[0][3], false, 'result line is marked failed');
  assert.equal(results[0][4], 'big.mp4');
  // ffmpeg was never invoked on the output: no conversion, no verification.
  const convertCalls = spawn.calls.filter((c) => {
    const j = c.args.join(' ');
    return !j.includes('-show_entries') && !j.includes('-f null') && !j.includes('--query-gpu');
  });
  assert.equal(convertCalls.length, 0, 'ffmpeg conversion was never invoked');
});

test('run converts when the output path exists but is not a symlink', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    // A regular file already sits at the output path (e.g. a previous run):
    // it is overwritten (-y), not refused. Both input and output are regular.
    lstat: async () => ({ isSymbolicLink: () => false, isFile: () => true }),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.equal(result.failed, 0);
  const convertCalls = spawn.calls.filter((c) => c.args.join(' ').includes('hevc_nvenc'));
  assert.equal(convertCalls.length, 1, 'the conversion ran');
});

test('run refuses to probe when the input is a symlink', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    // The input was swapped for a symlink after the scan: probing it would read
    // through the link, so the job must be refused before ffprobe runs.
    lstat: async () => ({ isSymbolicLink: () => true, isFile: () => false }),
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 1);
  assert.match(result.failures[0].error, /not a regular file/);
  // ffprobe was never invoked on the symlinked input.
  const probeCalls = spawn.calls.filter((c) => c.args.join(' ').includes('-show_entries'));
  assert.equal(probeCalls.length, 0, 'ffprobe was never invoked');
});

test('run refuses to convert when the input is swapped to a symlink after probing', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  // The input is a regular file when probed but swapped to a symlink before
  // conversion (the TOCTOU window); the convert-time re-validation must catch it.
  let inputChecks = 0;

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    lstat: async (p) => {
      if (p === '/v/big.mp4') {
        inputChecks += 1;
        return inputChecks === 1
          ? { isSymbolicLink: () => false, isFile: () => true }  // probe: regular
          : { isSymbolicLink: () => true, isFile: () => false }; // convert: symlink
      }
      return { isSymbolicLink: () => false, isFile: () => true }; // output: regular
    },
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 1);
  assert.match(result.failures[0].error, /not a regular file/);
  // ffmpeg was never invoked on the swapped input (no conversion, no verify).
  const convertCalls = spawn.calls.filter((c) => {
    const j = c.args.join(' ');
    return !j.includes('-show_entries') && !j.includes('-f null') && !j.includes('--query-gpu');
  });
  assert.equal(convertCalls.length, 0, 'ffmpeg conversion was never invoked');
});

test('run keeps the original by default even when the output is smaller', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(), // output 500 < input 1000
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(unlinked, [], 'original must be kept by default');
});

test('run keeps the original by default even when the output is larger', async () => {
  const ui = fakeUi();
  const unlinked = [];
  // Output larger than the input; the size check is skipped by default
  // (only --remove deletes the original, so only --remove enforces it).
  const biggerStat = async (p) => ({ size: p.endsWith('.265.mp4') ? 2000 : 1000 });
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: biggerStat,
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(unlinked, [], 'original must be kept by default');
});

test('run --remove keeps the original when the output is not smaller', async () => {
  const ui = fakeUi();
  const unlinked = [];
  // With --remove the size check guards the deletion: a larger output fails
  // the job and the original stays.
  const biggerStat = async (p) => ({ size: p.endsWith('.265.mp4') ? 2000 : 1000 });
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });

  const result = await run({ ...config, remove: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: biggerStat,
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 1);
  assert.deepEqual(unlinked, [], 'original must be kept when the size check fails');
  assert.match(result.failures[0].error, /not smaller/);
});

test('run copies audio when source is already mp3', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, audioCodec: 'mp3' });
  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const convertCall = spawn.calls.find((c) => c.args.join(' ').includes('-c:a'));
  assert.ok(convertCall.args.join(' ').includes('-c:a copy'));
});

test('run reports probe failure and continues with other files', async () => {
  const ui = fakeUi();
  // ffprobe fails for bad.mp4 by returning non-zero: emulate via heights sentinel
  const spawn = createRunSpawn({ heights: { 'good.mp4': 1080 } });
  // override: make ffprobe fail for bad.mp4
  const originalSpawn = spawn;
  const wrappedSpawn = function (cmd, args) {
    const file = args[args.length - 1];
    if (args.join(' ').includes('-show_entries') && path.basename(file) === 'bad.mp4') {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdout.resume = () => {};
      queueMicrotask(() => {
        child.stderr.emit('data', Buffer.from('moov atom not found'));
        child.emit('close', 1);
      });
      return child;
    }
    return originalSpawn(cmd, args);
  };

  const result = await run(config, {
    readdir: fakeReaddir(['/v/good.mp4', '/v/bad.mp4']),
    spawn: wrappedSpawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });

  assert.equal(result.converted, 1);
  assert.equal(result.failed, 1, 'the probe failure counts toward failed');
  assert.ok(
    result.failures.some((f) => f.file === '/v/bad.mp4'),
    'the probe failure is listed in failures',
  );
  const badStatus = ui.events.find((e) => e[0] === 'status' && e[1] === 'bad.mp4');
  assert.ok(badStatus, 'expected a status line for bad.mp4');
  assert.equal(badStatus[2], 'failed');
  const summary = ui.events.find((e) => e[0] === 'summary');
  assert.equal(summary[1].failed, 1, 'the summary counts the probe failure');
});

test('run reports probe failures when no file can be probed', async () => {
  const ui = fakeUi();
  // ffprobe fails for every file (corrupt), so nothing is ever queued.
  const spawn = function () {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.resume = () => {};
    queueMicrotask(() => {
      child.stderr.emit('data', Buffer.from('moov atom not found'));
      child.emit('close', 1);
    });
    return child;
  };

  const result = await run(config, {
    readdir: fakeReaddir(['/v/a.mp4', '/v/b.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 2, 'both probe failures count');
  assert.equal(result.failures.length, 2);
  // The misleading "nothing to do" notice must not appear when files failed.
  assert.ok(
    !ui.events.some((e) => e[0] === 'info' && e[1] === 'no qualified video files found'),
    'must not claim there was nothing to do',
  );
  const summary = ui.events.find((e) => e[0] === 'summary');
  assert.equal(summary[1].failed, 2, 'the summary counts both probe failures');
});

test('run interactive processes only the user-selected subset', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'a.mp4': 1080, 'b.mp4': 1080 } });
  const result = await run({ ...config, interactive: true, remove: true }, {
    readdir: fakeReaddir(['/v/a.mp4', '/v/b.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
    selectFromQueue: async (jobs) => jobs.filter((j) => j.file === '/v/a.mp4'),
  });
  assert.equal(result.converted, 1);
  assert.deepEqual(unlinked, ['/v/a.mp4'], 'only the selected file should be processed/deleted');
});

test('run interactive quits without processing when the selection is null', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'a.mp4': 1080 } });
  const result = await run({ ...config, interactive: true }, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
    selectFromQueue: async () => null,
  });
  assert.equal(result.converted, 0);
  assert.equal(result.failed, 0);
  assert.deepEqual(unlinked, [], 'nothing should be processed or deleted after quitting');
});

test('run exits with a notice when no file is above 720p', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'small.mp4': 480 } });

  const result = await run(config, {
    readdir: fakeReaddir(['/v/small.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.skipped, 1);
  assert.deepEqual(unlinked, []);
  const notice = ui.events.find((e) => e[0] === 'info' && e[1] === 'no qualified video files found');
  assert.ok(notice, 'expected the no-qualified-files notice');
  // No conversion or summary should run after the notice.
  assert.ok(!ui.events.some((e) => e[0] === 'summary'), 'no summary after the notice');
  assert.ok(!ui.events.some((e) => e[0] === 'progress'), 'no progress after the notice');
});

test('run exits with a notice when the folder has no mp4 files', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn();

  const result = await run(config, {
    readdir: fakeReaddir([]),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.skipped, 0);
  const notice = ui.events.find((e) => e[0] === 'info' && e[1] === 'no qualified video files found');
  assert.ok(notice, 'expected the no-qualified-files notice');
});

test('run exits with a notice before interactive when the queue is empty', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'small.mp4': 480 } });
  let selectionCalled = false;

  const result = await run({ ...config, interactive: true }, {
    readdir: fakeReaddir(['/v/small.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
    selectFromQueue: async () => { selectionCalled = true; return []; },
  });

  assert.equal(result.converted, 0);
  assert.equal(result.failed, 0);
  assert.equal(selectionCalled, false, 'interactive selection must not run on an empty queue');
  const notice = ui.events.find((e) => e[0] === 'info' && e[1] === 'no qualified video files found');
  assert.ok(notice, 'expected the no-qualified-files notice');
});

const GB = 1024 ** 3;

test('run --size skips files below the threshold before probing', async () => {
  const ui = fakeUi();
  const unlinked = [];
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080, 'small.mp4': 1080 } });
  // big.mp4 = 3GB (kept), small.mp4 = 1GB (filtered out by --size 2G)
  const statBySize = async (p) => ({ size: p.endsWith('big.mp4') ? 3 * GB : 1 * GB });

  const result = await run({ ...config, minSize: 2 * GB, remove: true }, {
    readdir: fakeReaddir(['/v/big.mp4', '/v/small.mp4']),
    spawn,
    stat: statBySize,
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.equal(result.skipped, 1, 'the sub-threshold file counts as skipped');
  assert.deepEqual(unlinked, ['/v/big.mp4']);

  // small.mp4 must never be probed: it is filtered out before the check.
  const probed = spawn.calls
    .filter((c) => c.args.join(' ').includes('-show_entries'))
    .map((c) => c.args[c.args.length - 1]);
  assert.ok(probed.includes('/v/big.mp4'), 'big.mp4 should be probed');
  assert.ok(!probed.includes('/v/small.mp4'), 'small.mp4 should not be probed');
});

test('run --size keeps a file exactly at the threshold', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'exact.mp4': 1080 } });
  // Input is exactly the threshold; the (smaller) output keeps verification happy.
  const statExact = async (p) => ({ size: p.endsWith('.265.mp4') ? 500 : 2 * GB });

  const result = await run({ ...config, minSize: 2 * GB }, {
    readdir: fakeReaddir(['/v/exact.mp4']),
    spawn,
    stat: statExact,
    unlink: async () => {},
    ui,
  });

  assert.equal(result.converted, 1, 'a file equal to the threshold is not "smaller than"');
});

test('run --size filters small files out of the interactive selection', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080, 'small.mp4': 1080 } });
  const statBySize = async (p) => ({ size: p.endsWith('big.mp4') ? 3 * GB : 1 * GB });
  let offered = null;

  const result = await run({ ...config, interactive: true, minSize: 2 * GB }, {
    readdir: fakeReaddir(['/v/big.mp4', '/v/small.mp4']),
    spawn,
    stat: statBySize,
    unlink: async () => {},
    ui,
    selectFromQueue: async (jobs) => {
      offered = jobs.map((j) => j.file);
      return jobs;
    },
  });

  assert.deepEqual(offered, ['/v/big.mp4'], 'only the file at or above --size is offered');
  assert.equal(result.converted, 1);
});

test('run does not print the app line (index.js prints it once at the start)', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 480 } });
  await run(config, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  // The app line is printed once by index.js at the very start; run() must not
  // print it, so it is not repeated when running after the wizard.
  assert.ok(!ui.events.some((e) => e[0] === 'title'), 'run does not print the app line');
});

test('run prints a remove debug notice when --remove and --debug are set', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 1080 } });
  await run({ ...config, remove: true, debug: true }, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const notice = ui.events.find((e) => e[0] === 'debug' && e[1].includes('original files will be removed'));
  assert.ok(notice, 'expected a remove notice');
});

test('run does not print a remove notice without --remove', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 1080 } });
  await run({ ...config, debug: true }, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const notice = ui.events.find((e) => (e[0] === 'info' || e[0] === 'debug') && e[1].includes('original files will be removed'));
  assert.equal(notice, undefined);
});

test('run mentions the --size threshold in a debug notice', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 480 } });
  await run({ ...config, minSize: 2 * 1024 ** 3, debug: true }, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const note = ui.events.find((e) => e[0] === 'debug' && e[1].includes('are ignored'));
  assert.ok(note, 'expected a --size note');
  assert.match(note[1], /2GB/, 'the threshold is shown');
});

test('run does not print a --size note without --size', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 480 } });
  await run({ ...config, debug: true }, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const note = ui.events.find((e) => (e[0] === 'info' || e[0] === 'debug') && e[1].includes('are ignored'));
  assert.equal(note, undefined);
});

test('run reports the found count with a probing hint, not the encoder', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 480 } });
  await run(config, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const found = ui.events.find((e) => e[0] === 'info' && e[1].startsWith('found '));
  assert.ok(found, 'expected a found line');
  assert.match(found[1], /probing \.\.\.$/, 'the found line ends with the probing hint');
  assert.ok(!found[1].includes('encoder:'), 'the found line no longer mentions the encoder');
});

test('run spins the scan line and settles it into an info line', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 480 } });
  await run(config, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const scanText = 'scanning /v for video files...';
  const spinStart = ui.events.find((e) => e[0] === 'spin-start' && e[1] === scanText);
  assert.ok(spinStart, 'expected the scan line to start a spinner');
  const spinInfo = ui.events.find((e) => e[0] === 'spin-info' && e[1] === scanText);
  assert.ok(spinInfo, 'expected the scan line to settle into an info line');
  assert.ok(
    ui.events.indexOf(spinStart) < ui.events.indexOf(spinInfo),
    'the spinner must start before the line settles',
  );
});

test('run lists every active switch notice before scanning starts', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'uhd.mp4': 2160 } });
  await run({ ...config, fullHd: true, remove: true, debug: true, minSize: 500, interactive: true }, {
    readdir: fakeReaddir(['/v/uhd.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
    selectFromQueue: async (jobs) => jobs,
  });
  // The scanning line settles via spinnerToInfo (spin-info); the switch
  // notices are debug. Compare their positions in the full event list to
  // verify the notices come first.
  const scanIdx = ui.events.findIndex((e) => e[0] === 'spin-info' && e[1].startsWith('scanning '));
  assert.ok(scanIdx >= 0, 'expected a scanning line');
  const notices = [
    'selecting > 1080p',
    'original files will be removed',
    'are ignored',
    'interactive mode:',
  ];
  for (const needle of notices) {
    const idx = ui.events.findIndex((e) => e[0] === 'debug' && e[1].includes(needle));
    assert.ok(idx >= 0, `expected a debug notice containing "${needle}"`);
    assert.ok(idx < scanIdx, `the "${needle}" notice must come before scanning`);
  }
  // A blank line separates the switch list from the scan line: it comes after
  // every notice and before scanning.
  const blankIdx = ui.events.findIndex((e) => e[0] === 'blank');
  assert.ok(blankIdx >= 0, 'expected a blank line after the switch list');
  assert.ok(blankIdx < scanIdx, 'the blank line must come before scanning');
  const lastNoticeIdx = Math.max(...notices.map((n) => ui.events.findIndex((e) => e[0] === 'debug' && e[1].includes(n))));
  assert.ok(blankIdx > lastNoticeIdx, 'the blank line must come after the switch notices');
});

test('run suppresses the switch list in wizard mode (the wizard lists them as i lines)', async () => {
  const ui = fakeUi();
  await run({ ...config, wizard: true, fullHd: true, remove: true, debug: true, minSize: 500 }, {
    readdir: fakeReaddir(['/v/uhd.mp4']),
    spawn: createRunSpawn({ heights: { 'uhd.mp4': 2160 } }),
    stat: statFactory(),
    unlink: async () => {},
    ui,
    selectFromQueue: async (jobs) => jobs,
  });
  // The wizard already lists the provided options as "i" lines up front, so
  // run() must not repeat them as "d" switch notices.
  const needles = ['selecting >', 'original files will be removed', 'are ignored'];
  for (const needle of needles) {
    assert.ok(
      !ui.events.some((e) => e[0] === 'debug' && e[1].includes(needle)),
      `no "${needle}" switch notice in wizard mode`,
    );
  }
  // The suppressed switch list leaves no trailing blank of its own; the only
  // blank line is the wizard/run separation right before scanning.
  const scanIdx = ui.events.findIndex((e) => e[0] === 'spin-info' && e[1].startsWith('scanning '));
  const blankIdx = ui.events.findIndex((e) => e[0] === 'blank');
  assert.ok(blankIdx >= 0, 'expected a blank line before scanning');
  assert.ok(blankIdx < scanIdx, 'the blank line must come before scanning');
});

test('run prints no switch notices without --debug', async () => {
  const ui = fakeUi();
  // Switches are set, but debug is off: none of the notices should appear.
  await run({ ...config, fullHd: true, remove: true, minSize: 500 }, {
    readdir: fakeReaddir(['/v/uhd.mp4']),
    spawn: createRunSpawn({ heights: { 'uhd.mp4': 2160 } }),
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const needles = ['selecting >', 'original files will be removed', 'are ignored', 'interactive mode:'];
  for (const needle of needles) {
    assert.ok(
      !ui.events.some((e) => (e[0] === 'info' || e[0] === 'debug') && e[1].includes(needle)),
      `no "${needle}" notice without --debug`,
    );
  }
});

test('run prints an interactive debug notice only with --debug and --interactive', async () => {
  const withBoth = fakeUi();
  await run({ ...config, debug: true, interactive: true }, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn: createRunSpawn({ heights: { 'a.mp4': 480 } }),
    stat: statFactory(),
    unlink: async () => {},
    ui: withBoth,
    selectFromQueue: async (jobs) => jobs,
  });
  assert.ok(
    withBoth.events.some((e) => e[0] === 'debug' && e[1].includes('interactive mode:')),
    'expected an interactive debug notice with --debug and --interactive',
  );

  // --interactive without --debug: the notice is suppressed.
  const withoutDebug = fakeUi();
  await run({ ...config, interactive: true }, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn: createRunSpawn({ heights: { 'a.mp4': 480 } }),
    stat: statFactory(),
    unlink: async () => {},
    ui: withoutDebug,
    selectFromQueue: async (jobs) => jobs,
  });
  assert.ok(
    !withoutDebug.events.some((e) => e[0] === 'debug' && e[1].includes('interactive mode:')),
    'no interactive notice without --debug',
  );
});

test('run prints a result line per file with queue number, marker, and sizes', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 1080, 'b.mp4': 1080 } });
  await run(config, {
    readdir: fakeReaddir(['/v/a.mp4', '/v/b.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const results = ui.events.filter((e) => e[0] === 'result');
  assert.equal(results.length, 2, 'one result line per file');
  // event shape: ['result', num, total, ok, label, detail]
  // probe reports 2GB; statFactory reports 500B for the .265.mp4 output. The
  // detail ends with the total time (a few ms in this test -> "<1 min").
  assert.deepEqual(results[0].slice(1), [1, 2, true, 'a.mp4', '(2GB -> 500B), <1 min']);
  assert.deepEqual(results[1].slice(1), [2, 2, true, 'b.mp4', '(2GB -> 500B), <1 min']);
});

test('run prints a failed result line with the original size only', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'a.mp4': 1080 }, convertOk: false });
  const result = await run(config, {
    readdir: fakeReaddir(['/v/a.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(result.failed, 1);
  const results = ui.events.filter((e) => e[0] === 'result');
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].slice(1), [1, 1, false, 'a.mp4', '(2GB)']);
});

test('run shows the parent folder in the result line for subdirectory files', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'file.mp4': 1080 } });
  // Tree: /v/abc/xyz/file.mp4 — the label shows only one level up: xyz/file.mp4.
  const tree = {
    '/v': ['abc'],
    '/v/abc': ['xyz'],
    '/v/abc/xyz': ['file.mp4'],
  };
  await run(config, {
    readdir: treeReaddir(tree),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const results = ui.events.filter((e) => e[0] === 'result');
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].slice(1), [1, 1, true, 'xyz/file.mp4', '(2GB -> 500B), <1 min']);
});

test('run --fullhd queues only >1080p and transcodes to 1080p', async () => {
  const ui = fakeUi();
  const unlinked = [];
  // hd.mp4 is exactly 1080 (ignored under --fullhd); uhd.mp4 is 2160 (queued).
  const spawn = createRunSpawn({ heights: { 'hd.mp4': 1080, 'uhd.mp4': 2160 } });

  const result = await run({ ...config, fullHd: true, remove: true }, {
    readdir: fakeReaddir(['/v/hd.mp4', '/v/uhd.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async (p) => { unlinked.push(p); },
    ui,
  });

  assert.equal(result.converted, 1);
  assert.equal(result.skipped, 1, 'the 1080p file is ignored under --fullhd');
  assert.deepEqual(unlinked, ['/v/uhd.mp4']);

  // The conversion scales to 1080, not 720.
  const convertCall = spawn.calls.find((c) => c.args.join(' ').includes('-vf'));
  assert.ok(convertCall, 'expected a conversion call');
  assert.ok(
    convertCall.args.join(' ').includes("scale=w='floor(iw*1080/ih/16+0.5)*16':h=1080"),
    'expected scale to 1080',
  );
});

test('run --fullhd prints the mode debug notice', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'uhd.mp4': 2160 } });
  await run({ ...config, fullHd: true, debug: true }, {
    readdir: fakeReaddir(['/v/uhd.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const notice = ui.events.find((e) => e[0] === 'debug' && e[1].includes('selecting > 1080p'));
  assert.ok(notice, 'expected the --fullhd debug notice');
  assert.match(notice[1], /transcode to 1080p/);
});

// --- Mirror mode (-m / --mirror) ---

/** The conversion call: anything that is not a probe, decode check, or smi query. */
const isConvertCall = (c) => {
  const j = c.args.join(' ');
  return !j.includes('-show_entries') && !j.includes('-f null') && !j.includes('--query-gpu');
};

test('run --mirror queues a video exactly at the threshold (inclusive)', async () => {
  const ui = fakeUi();
  // 720p is exactly the default threshold: skipped in the default (exclusive)
  // mode, queued in mirror mode.
  const spawn = createRunSpawn({ heights: { 'exact.mp4': 720 } });
  const result = await run({ ...config, mirror: true }, {
    readdir: fakeReaddir(['/v/exact.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(result.converted, 1, 'a 720p video is queued in mirror mode');
});

test('run skips a video exactly at the threshold by default (exclusive)', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'exact.mp4': 720 } });
  const result = await run(config, {
    readdir: fakeReaddir(['/v/exact.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(result.converted, 0, 'a 720p video is not queued in the default mode');
  assert.equal(result.skipped, 1);
});

test('run --mirror re-encodes at the source resolution (no video filter)', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  const result = await run({ ...config, mirror: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(result.converted, 1);
  const convertCall = spawn.calls.find(isConvertCall);
  assert.ok(convertCall, 'expected a conversion call');
  const joined = convertCall.args.join(' ');
  assert.ok(!joined.includes('-vf'), `mirror mode must not apply a video filter, got: ${joined}`);
  assert.ok(!joined.includes('scale='), 'no scale filter in mirror mode');
  assert.ok(joined.includes('hevc_nvenc'), 'video still re-encoded');
});

test('run --mirror --fullhd queues 1080p and skips 720p', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'hd.mp4': 1080, 'sd.mp4': 720 } });
  const result = await run({ ...config, mirror: true, fullHd: true }, {
    readdir: fakeReaddir(['/v/hd.mp4', '/v/sd.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(result.converted, 1, '1080p is queued at the inclusive threshold');
  assert.equal(result.skipped, 1, '720p is below the 1080p threshold');
});

test('run --mirror prints the mode debug notice', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  await run({ ...config, mirror: true, debug: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const notice = ui.events.find((e) => e[0] === 'debug' && e[1].includes('mirror mode:'));
  assert.ok(notice, 'expected the --mirror debug notice');
  assert.match(notice[1], /at or above 720p/);
});

test('run --exregex prints the exclusion debug notice', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  await run({ ...config, exRegex: ['*.tmp', 'temp*'], debug: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const notice = ui.events.find((e) => e[0] === 'debug' && e[1].includes('excluding names matching:'));
  assert.ok(notice, 'expected the --exregex debug notice');
  assert.match(notice[1], /\*\.tmp, temp\*/);
});

// --- VRAM-aware lookahead adaptation ---

/** Extract the -rc-lookahead value from the NVENC conversion call. */
function lookaheadIn(spawn) {
  const convertCall = spawn.calls.find((c) => c.args.includes('-rc-lookahead'));
  assert.ok(convertCall, 'expected an NVENC conversion call');
  return convertCall.args[convertCall.args.indexOf('-rc-lookahead') + 1];
}

test('run uses default lookahead 48 when VRAM is ample', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, freeVramMib: 10000 });
  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(lookaheadIn(spawn), '48');
});

test('run drops lookahead to 0 when VRAM cannot fit even the smallest level', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, freeVramMib: 1 });
  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(lookaheadIn(spawn), '0');
});

test('run picks the highest lookahead that fits the free VRAM', async () => {
  const ui = fakeUi();
  // The fake probe reports 1920x1080; the default target height is 720.
  const analysis = { video: { width: 1920, height: 1080 } };
  const freeVramMib = 450;
  const expected = String(chooseLookahead({ analysis, targetHeight: 720, freeVramMib }));
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, freeVramMib });
  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(lookaheadIn(spawn), expected);
  // Sanity: 450 MiB is tight enough that the full lookahead does not fit.
  assert.ok(Number(expected) < 48, 'expected a reduced lookahead for tight VRAM');
});

test('run --debug reports free VRAM and the chosen lookahead', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, freeVramMib: 713 });
  await run({ ...config, debug: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const debugLines = ui.events.filter((e) => e[0] === 'debug').map((e) => e[1]);
  assert.ok(debugLines.some((l) => l.includes('free VRAM: 713 MiB')), 'expected a free-VRAM debug line');
  assert.ok(debugLines.some((l) => /rc-lookahead \d+/.test(l)), 'expected a lookahead debug line');
});

test('run keeps default lookahead when nvidia-smi is unavailable', async () => {
  const ui = fakeUi();
  // freeVramMib unset => the fake nvidia-smi exits non-zero => default lookahead.
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  await run({ ...config, debug: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(lookaheadIn(spawn), '48');
  const debugLines = ui.events.filter((e) => e[0] === 'debug').map((e) => e[1]);
  assert.ok(debugLines.some((l) => l.includes('nvidia-smi unavailable')), 'expected an unavailable-VRAM debug line');
});

test('run without --fullhd does not print the fullhd notice', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  await run({ ...config, debug: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const notice = ui.events.find((e) => (e[0] === 'info' || e[0] === 'debug') && e[1].includes('selecting > 1080p'));
  assert.equal(notice, undefined);
});

test('run --debug prints the full ffmpeg command', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  await run({ ...config, debug: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const debugLines = ui.events.filter((e) => e[0] === 'debug');
  assert.ok(debugLines.length >= 1, 'expected at least one debug line');
  const cmdLine = debugLines.find((e) => e[1].startsWith("'ffmpeg' "));
  assert.ok(cmdLine, 'expected a debug line with the ffmpeg command');
  assert.ok(cmdLine[1].includes('hevc_nvenc'), 'debug line includes the encoder');
});

test('run without --debug prints no debug lines', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const debugLines = ui.events.filter((e) => e[0] === 'debug');
  assert.equal(debugLines.length, 0);
});

test('run --debug prints the NVENC failure reason prefixed with the filename', async () => {
  const ui = fakeUi();
  // NVENC fails, libx265 retry succeeds.
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, nvencConvertFails: true });
  const result = await run({ ...config, debug: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(result.converted, 1, 'the libx265 retry succeeds');
  const nvencLine = ui.events.find((e) => e[0] === 'debug' && e[1].includes('NVENC failed'));
  assert.ok(nvencLine, 'expected an NVENC failure debug line');
  assert.match(nvencLine[1], /^big\.mp4: NVENC failed:/, 'prefixed with the filename');
  assert.match(nvencLine[1], /encode error/, 'includes the encoder error reason');
});

test('run --debug prints the failure reason when verification fails', async () => {
  const ui = fakeUi();
  // Conversion succeeds but the decode check fails.
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, decodeOk: false });
  const result = await run({ ...config, debug: true }, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  assert.equal(result.failed, 1);
  const failLine = ui.events.find((e) => e[0] === 'debug' && e[1].includes('verification failed'));
  assert.ok(failLine, 'expected a verification-failure debug line');
  assert.match(failLine[1], /^big\.mp4: /, 'prefixed with the filename');
});

test('run without --debug prints no failure debug lines', async () => {
  const ui = fakeUi();
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 }, convertOk: false });
  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
  });
  const debugLines = ui.events.filter((e) => e[0] === 'debug');
  assert.equal(debugLines.length, 0, 'no debug lines without --debug');
});

test('run shows elapsed time alongside the time-left ETA on the progress bar', async () => {
  const ui = fakeUi();
  // Scripted clock, one entry per now() call in order: jobStart, then per
  // progress sample the etaTracker read followed by the elapsed read (the
  // elapsed read happens on every sample, even the final 100% one). The two
  // conversion samples are 0.3 -> 0.6 two seconds (2000ms) apart — inside the
  // tracker's 4s window — so its rate is 0.3/2000 per ms and the ETA at f=0.6
  // is 0.4 / (0.3/2000) = 2667ms ("<1 min"); 3s have elapsed since jobStart.
  const times = [0, 1000, 1000, 3000, 3000, 3000, 3000];
  let i = 0;
  const spawn = createRunSpawn({
    heights: { 'big.mp4': 1080 },
    convertProgress: 'out_time_ms=3000000\nprogress=continue\nout_time_ms=6000000\nprogress=continue\nout_time_ms=10000000\nprogress=end\n',
  });
  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
    now: () => times[i++] ?? 3000,
  });
  const etas = ui.events.filter((e) => e[0] === 'progress').map((e) => e[3]);
  assert.deepEqual(etas, [
    '', // f=0.3: first sample, no rate yet -> no ETA
    '<1 min elapsed, <1 min left', // f=0.6: elapsed + time left
    '', // f=1.0: complete, no ETA
  ]);
});

test('run appends the total time (transcode + verify) to the success result line', async () => {
  const ui = fakeUi();
  // The clock is consumed in call order: jobStart, the conversion progress
  // reads (0.5 then 1.0), then the final total-time read. Only the first and
  // last matter here — jobStart=0 and total=12 min — so the middle reads are
  // filler and the fallback covers any extra call.
  const times = [0, 0, 0, 0, 720000];
  let i = 0;
  const spawn = createRunSpawn({ heights: { 'big.mp4': 1080 } });
  await run(config, {
    readdir: fakeReaddir(['/v/big.mp4']),
    spawn,
    stat: statFactory(),
    unlink: async () => {},
    ui,
    now: () => times[i++] ?? 720000,
  });
  const success = ui.events.find((e) => e[0] === 'result' && e[3] === true);
  assert.ok(success, 'expected a success result line');
  // detail is "(old -> new), <total time>"; the size part comes first.
  assert.match(success[5], /\(\S+ -> \S+\), 12 min$/, 'result detail ends with the total time');
});

/**
 * run() registers its interrupt cleanup on the real SIGINT/SIGTERM with the
 * real process.exit / fs.unlinkSync / process.stderr.write (the notice goes to
 * stderr), so these tests intercept those globals and capture the handler via
 * process.on. The handler
 * is fired from inside the fake spawn at the chosen pipeline stage; the
 * intercepted exit only records the code (it does not throw), so run() keeps
 * going and the test can assert on the cleanup's side effects. Everything is
 * restored in a finally so a leaked handler or stub can never affect another
 * test.
 */
function withSignalInterception(body) {
  const captured = [];
  const state = { unlinked: [], written: [], exited: [] };
  const origOn = process.on;
  const origOff = process.off;
  const origExit = process.exit;
  const origUnlinkSync = fs.unlinkSync;
  const origWrite = process.stderr.write;

  process.on = function (sig, listener) {
    if (sig === 'SIGINT' || sig === 'SIGTERM') captured.push(listener);
    return origOn.call(this, sig, listener);
  };
  process.off = function (sig, listener) {
    const i = captured.indexOf(listener);
    if (i !== -1) captured.splice(i, 1);
    return origOff.call(this, sig, listener);
  };
  process.exit = (code) => { state.exited.push(code); };
  fs.unlinkSync = (p) => { state.unlinked.push(p); };
  process.stderr.write = (chunk) => { state.written.push(String(chunk)); return true; };

  return Promise.resolve()
    .then(() => body({ captured, state }))
    .finally(() => {
      process.on = origOn;
      process.off = origOff;
      process.exit = origExit;
      fs.unlinkSync = origUnlinkSync;
      process.stderr.write = origWrite;
    });
}

test('run: a signal during conversion removes the partial output and exits 130', async () => {
  await withSignalInterception(async ({ captured, state }) => {
    const ui = fakeUi();
    const output = '/v/big.mp4.265.mp4';
    let fired = false;
    // Conversion child: fire the captured signal handler once, mid-encode
    // (currentOutput set, outputComplete still false), then finish normally.
    const spawn = function (cmd, args) {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdout.resume = () => {};
      child.kill = () => true;
      const joined = args.join(' ');
      queueMicrotask(() => {
        if (joined.includes('--query-gpu=memory.free')) { child.emit('close', 1); return; }
        if (joined.includes('-show_entries')) {
          const json = JSON.stringify({
            streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 }],
            format: { duration: '10.0', size: '2147483648' },
          });
          child.stdout.emit('data', Buffer.from(json));
          child.emit('close', 0);
          return;
        }
        if (joined.includes('-f null')) { child.emit('close', 0); return; }
        // conversion
        if (!fired && captured.length > 0) {
          fired = true;
          captured[0](); // fire the SIGINT handler synchronously
        }
        child.stdout.emit('data', Buffer.from('out_time_ms=10000000\nprogress=end\n'));
        child.emit('close', 0);
      });
      return child;
    };

    await run(config, {
      readdir: fakeReaddir(['/v/big.mp4']),
      spawn,
      stat: statFactory(),
      unlink: async () => {},
      ui,
    });

    assert.ok(fired, 'the signal handler was fired during conversion');
    assert.deepEqual(state.unlinked, [output], 'the partial output was removed');
    assert.ok(
      state.written.some((w) => w.includes('removed partial output') && w.includes(output)),
      'a removal notice was printed',
    );
    assert.deepEqual(state.exited, [130], 'exited with 130');
  });
});

test('run: a signal during verification preserves the output, kills the decode child, and asks for a manual check', async () => {
  await withSignalInterception(async ({ captured, state }) => {
    const ui = fakeUi();
    const output = '/v/big.mp4.265.mp4';
    let fired = false;
    const killedWith = []; // signals the decode child was killed with
    // Decode-check child: fire the captured signal handler once, while the
    // output is complete (outputComplete true), then pass the check.
    const spawn = function (cmd, args) {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdout.resume = () => {};
      const joined = args.join(' ');
      const isDecode = joined.includes('-f null');
      // Only the decode child records kills, so the assertion below proves the
      // signal handler killed the live decode child (not the stale conversion
      // child it would otherwise still point at).
      child.kill = (sig) => { if (isDecode) killedWith.push(sig); return true; };
      queueMicrotask(() => {
        if (joined.includes('--query-gpu=memory.free')) { child.emit('close', 1); return; }
        if (joined.includes('-show_entries')) {
          const json = JSON.stringify({
            streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 }],
            format: { duration: '10.0', size: '2147483648' },
          });
          child.stdout.emit('data', Buffer.from(json));
          child.emit('close', 0);
          return;
        }
        if (isDecode) {
          if (!fired && captured.length > 0) {
            fired = true;
            captured[0](); // fire the SIGINT handler during verification
          }
          child.emit('close', 0);
          return;
        }
        // conversion
        child.stdout.emit('data', Buffer.from('out_time_ms=10000000\nprogress=end\n'));
        child.emit('close', 0);
      });
      return child;
    };

    await run(config, {
      readdir: fakeReaddir(['/v/big.mp4']),
      spawn,
      stat: statFactory(),
      unlink: async () => {},
      ui,
    });

    assert.ok(fired, 'the signal handler was fired during verification');
    assert.deepEqual(state.unlinked, [], 'the complete output was NOT removed');
    assert.ok(
      state.written.some((w) => w.includes('manual check required') && w.includes(output)),
      'a manual-check notice was printed',
    );
    assert.deepEqual(killedWith, ['SIGKILL'], 'the live decode child was killed, not orphaned');
    assert.deepEqual(state.exited, [130], 'exited with 130');
  });
});