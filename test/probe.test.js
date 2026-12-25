import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeVideo } from '../src/probe.js';
import { createFakeSpawn, fakeProbeJson } from './helpers/fake-spawn.js';

test('analyzeVideo returns full analysis', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson({ height: 1080, audioCodec: 'aac', duration: '12.5', subtitles: 2 }) });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });

  assert.equal(analysis.video.height, 1080);
  assert.equal(analysis.video.width, 1920);
  assert.equal(analysis.video.codec, 'h264');
  assert.equal(analysis.durationMs, 12500);
  assert.deepEqual(analysis.audio, [{ codec: 'aac', channels: 2, sampleRate: '48000' }]);
  assert.equal(analysis.subtitleCount, 2);
  assert.equal(analysis.otherStreamCount, 0);
});

test('analyzeVideo detects mp3 audio and no subtitles', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson({ audioCodec: 'mp3' }) });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.equal(analysis.audio[0].codec, 'mp3');
  assert.equal(analysis.subtitleCount, 0);
});

test('analyzeVideo rejects when ffprobe exits non-zero', async () => {
  const spawn = createFakeSpawn({ code: 1, stderr: 'no such file' });
  await assert.rejects(
    () => analyzeVideo('/v/missing.mp4', { spawn }),
    /ffprobe failed.*exit 1.*no such file/s,
  );
});

test('analyzeVideo rejects when no video stream', async () => {
  const json = JSON.stringify({ streams: [{ codec_type: 'audio', codec_name: 'aac' }], format: {} });
  const spawn = createFakeSpawn({ stdout: json });
  await assert.rejects(() => analyzeVideo('/v/audio-only.mp4', { spawn }), /no video stream/);
});

test('analyzeVideo rejects on invalid JSON', async () => {
  const spawn = createFakeSpawn({ stdout: 'not json' });
  await assert.rejects(() => analyzeVideo('/v/bad.mp4', { spawn }), /invalid JSON/);
});

test('analyzeVideo passes correct ffprobe argv (no shell)', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson() });
  await analyzeVideo('/v/movie.mp4', { ffprobePath: '/usr/bin/ffprobe', spawn });
  assert.equal(spawn.calls.length, 1);
  const { cmd, args } = spawn.calls[0];
  assert.equal(cmd, '/usr/bin/ffprobe');
  assert.ok(args.includes('-of'));
  assert.ok(args.includes('json'));
  assert.equal(args[args.length - 1], '/v/movie.mp4');
  assert.ok(args.some((a) => a.includes('codec_type')));
});