import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFfmpegArgs, detectEncoder } from '../src/ffmpegArgs.js';
import { createFakeSpawn } from './helpers/fake-spawn.js';

const analysisMp3 = {
  durationMs: 10000,
  video: { codec: 'h264', width: 1920, height: 1080, pixFmt: 'yuv420p' },
  audio: [{ codec: 'mp3', channels: 2, sampleRate: '48000' }],
  subtitleCount: 0,
  otherStreamCount: 0,
};

const analysisAac = {
  ...analysisMp3,
  audio: [{ codec: 'aac', channels: 2, sampleRate: '48000' }],
};

test('NVENC path contains hardware options and lanczos filter', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'hevc_nvenc' });
  const joined = args.join(' ');
  assert.ok(args.includes('hevc_nvenc'));
  assert.ok(args.includes('-pix_fmt') && args[args.indexOf('-pix_fmt') + 1] === 'nv12');
  assert.ok(joined.includes('-cq 23'));
  assert.ok(joined.includes('-multipass fullres'));
  assert.ok(joined.includes('-rc-lookahead 48'));
  assert.ok(joined.includes('-temporal-aq 1'));
  assert.ok(joined.includes('-spatial-aq 1'));
  assert.ok(joined.includes('scale=-2:720:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp'));
  assert.ok(!joined.includes('-tag:v'), 'NVENC path should not set hvc1 tag');
  assert.ok(!joined.includes('-crf'), 'NVENC path should not use crf');
});

test('libx265 path contains software options and hvc1 tag', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const joined = args.join(' ');
  assert.ok(args.includes('libx265'));
  assert.ok(joined.includes('-tag:v hvc1'));
  assert.ok(joined.includes('-crf 23'));
  assert.ok(joined.includes('-pix_fmt yuv420p'));
  assert.ok(!joined.includes('hevc_nvenc'));
  assert.ok(!joined.includes('-multipass'));
});

test('audio copied when source is already mp3', () => {
  const args = buildFfmpegArgs({ analysis: analysisMp3, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const joined = args.join(' ');
  assert.ok(joined.includes('-c:a copy'));
  assert.ok(!joined.includes('libmp3lame'));
});

test('audio transcoded to mp3 192k when source is not mp3', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const joined = args.join(' ');
  assert.ok(joined.includes('-c:a libmp3lame'));
  assert.ok(joined.includes('-b:a 192k'));
  assert.ok(!joined.includes('-c:a copy'));
});

test('stream mapping, subtitle drop and faststart always present', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const joined = args.join(' ');
  assert.ok(joined.includes('-map 0:v:0'));
  assert.ok(joined.includes('-map 0:a?'));
  assert.ok(joined.includes('-sn'));
  assert.ok(joined.includes('-movflags +faststart'));
  assert.ok(joined.endsWith('-f mp4 out.mp4'));
});

test('input position follows -i', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const iIdx = args.indexOf('-i');
  assert.equal(args[iIdx + 1], 'in.mp4');
  assert.ok(args.includes('-nostdin'));
});

test('detectEncoder picks hevc_nvenc when listed', async () => {
  const spawn = createFakeSpawn({ stdout: ' V..... hevc_nvenc              nvenc H.264 (codec)\n V..... libx265              libx265 H.265\n' });
  const enc = await detectEncoder({ ffmpegPath: 'ffmpeg', spawn });
  assert.equal(enc, 'hevc_nvenc');
});

test('detectEncoder falls back to libx265', async () => {
  const spawn = createFakeSpawn({ stdout: ' V..... libx265              libx265 H.265\n' });
  const enc = await detectEncoder({ ffmpegPath: 'ffmpeg', spawn });
  assert.equal(enc, 'libx265');
});

test('detectEncoder falls back to libx265 on spawn error', async () => {
  const spawn = createFakeSpawn({ error: new Error('ENOENT') });
  const enc = await detectEncoder({ ffmpegPath: 'nope', spawn });
  assert.equal(enc, 'libx265');
});