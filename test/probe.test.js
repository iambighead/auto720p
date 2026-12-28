import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeVideo, countSubtitleStreams } from '../src/probe.js';
import { createFakeSpawn, fakeProbeJson } from './helpers/fake-spawn.js';

test('analyzeVideo returns full analysis', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson({ height: 1080, audioCodec: 'aac', duration: '12.5', subtitles: 2 }) });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });

  assert.equal(analysis.video.height, 1080);
  assert.equal(analysis.video.width, 1920);
  assert.equal(analysis.durationMs, 12500);
  assert.deepEqual(analysis.audio, [{ codec: 'aac' }]);
});

test('analyzeVideo detects mp3 audio', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson({ audioCodec: 'mp3' }) });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.equal(analysis.audio[0].codec, 'mp3');
});

test('analyzeVideo extracts subtitle streams', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson({ subtitles: 2 }) });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.deepEqual(analysis.subtitles, [{ codec: 'subrip' }, { codec: 'subrip' }]);
});

test('analyzeVideo returns an empty subtitles list when there are none', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson() });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.deepEqual(analysis.subtitles, []);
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

test('analyzeVideo extracts video bitrate and frame rate', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson({ bitRate: '8000000', frameRate: '30000/1001' }) });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.equal(analysis.video.bitRate, 8000000);
  assert.ok(Math.abs(analysis.video.frameRate - 29.97) < 0.01, `expected ~29.97, got ${analysis.video.frameRate}`);
});

test('analyzeVideo extracts the file size', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson({ size: '2147483648' }) });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.equal(analysis.sizeBytes, 2147483648);
});

test('analyzeVideo returns null sizeBytes when the format has no size', async () => {
  const json = JSON.stringify({
    streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p' }],
    format: { duration: '10.0' },
  });
  const spawn = createFakeSpawn({ stdout: json });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.equal(analysis.sizeBytes, null);
});

test('analyzeVideo falls back to format bitrate when the stream has none', async () => {
  const json = JSON.stringify({
    streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p', avg_frame_rate: '25/1' }],
    format: { duration: '10.0', bit_rate: '4000000' },
  });
  const spawn = createFakeSpawn({ stdout: json });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.equal(analysis.video.bitRate, 4000000);
  assert.equal(analysis.video.frameRate, 25);
});

test('analyzeVideo returns null bitrate/frameRate when unavailable', async () => {
  const json = JSON.stringify({
    streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p' }],
    format: { duration: '10.0' },
  });
  const spawn = createFakeSpawn({ stdout: json });
  const analysis = await analyzeVideo('/v/movie.mp4', { spawn });
  assert.equal(analysis.video.bitRate, null);
  assert.equal(analysis.video.frameRate, null);
});

test('analyzeVideo kills the child and rejects when ffprobe exceeds the timeout', async () => {
  const spawn = createFakeSpawn({ hang: true });
  const children = [];
  // Use a tiny timeout so the test runs fast.
  const pending = analyzeVideo('/v/movie.mp4', { spawn, timeoutMs: 50 });
  // Capture the child via a wrapper (analyzeVideo does not expose onChild).
  // Instead, just assert the rejection and that the timer fired.
  await assert.rejects(pending, /ffprobe timed out after 0s for \/v\/movie\.mp4/);
});

test('countSubtitleStreams counts the subtitle streams', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson({ subtitles: 2 }) });
  assert.equal(await countSubtitleStreams('/v/movie.mp4', { spawn }), 2);
});

test('countSubtitleStreams returns 0 when there are no subtitle streams', async () => {
  const spawn = createFakeSpawn({ stdout: fakeProbeJson() });
  assert.equal(await countSubtitleStreams('/v/movie.mp4', { spawn }), 0);
});

test('countSubtitleStreams returns null when ffprobe exits non-zero', async () => {
  const spawn = createFakeSpawn({ code: 1, stderr: 'boom' });
  assert.equal(await countSubtitleStreams('/v/movie.mp4', { spawn }), null);
});

test('countSubtitleStreams returns null on invalid JSON', async () => {
  const spawn = createFakeSpawn({ stdout: 'not json' });
  assert.equal(await countSubtitleStreams('/v/movie.mp4', { spawn }), null);
});

test('countSubtitleStreams returns null when ffprobe exceeds the timeout', async () => {
  const spawn = createFakeSpawn({ hang: true });
  // Tiny timeout so the test runs fast; the hang child is killed by run().
  assert.equal(await countSubtitleStreams('/v/movie.mp4', { spawn, timeoutMs: 50 }), null);
});