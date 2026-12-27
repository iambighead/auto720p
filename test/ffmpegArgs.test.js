import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFfmpegArgs } from '../src/ffmpegArgs.js';

const analysisMp3 = {
  durationMs: 10000,
  video: { codec: 'h264', width: 1920, height: 1080, pixFmt: 'yuv420p', bitRate: 5000000, frameRate: 60 },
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
  assert.ok(joined.includes("scale=w='floor(iw*720/ih/16+0.5)*16':h=720:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp"));
  assert.ok(!joined.includes('-tag:v'), 'NVENC path should not set hvc1 tag');
  assert.ok(!joined.includes('-crf'), 'NVENC path should not use crf');
});

test('lookahead parameter overrides the default rc-lookahead', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'hevc_nvenc', lookahead: 12 });
  assert.equal(args[args.indexOf('-rc-lookahead') + 1], '12');
});

test('rc-lookahead defaults to 48 when not specified', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'hevc_nvenc' });
  assert.equal(args[args.indexOf('-rc-lookahead') + 1], '48');
});

test('frame rate is capped at 30fps in the video filter', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const vf = args[args.indexOf('-vf') + 1];
  assert.ok(vf.includes('fps=fps=30:round=near'), `expected fps cap in filter, got: ${vf}`);
  // the cap must come after the scale filter
  assert.ok(vf.indexOf('scale=') < vf.indexOf('fps='), 'fps filter should follow scale');
});

test('frame rate filter is omitted when the source is at or below 30fps', () => {
  const slow = { ...analysisAac, video: { ...analysisAac.video, frameRate: 24 } };
  const args = buildFfmpegArgs({ analysis: slow, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const vf = args[args.indexOf('-vf') + 1];
  assert.ok(!vf.includes('fps='), `expected no fps filter for a 24fps source, got: ${vf}`);
  assert.ok(vf.includes("scale=w='floor(iw*720/ih/16+0.5)*16':h=720"), 'scale filter must still be present');
});

test('frame rate filter is applied when the source frame rate is unknown', () => {
  const unknown = { ...analysisAac, video: { ...analysisAac.video, frameRate: null } };
  const args = buildFfmpegArgs({ analysis: unknown, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const vf = args[args.indexOf('-vf') + 1];
  assert.ok(vf.includes('fps=fps=30:round=near'), `expected fps cap for an unknown rate, got: ${vf}`);
});

test('NVENC targets the source bitrate via -b:v', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'hevc_nvenc' });
  assert.equal(args[args.indexOf('-b:v') + 1], '5000000');
});

test('libx265 targets the source bitrate (ABR) when known', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  assert.equal(args[args.indexOf('-b:v') + 1], '5000000');
  assert.ok(!args.includes('-crf'), 'ABR mode should not set -crf');
});

test('bitrate falls back gracefully when the source bitrate is unknown', () => {
  const noBitrate = {
    ...analysisAac,
    video: { ...analysisAac.video, bitRate: null },
  };
  const nvenc = buildFfmpegArgs({ analysis: noBitrate, input: 'in.mp4', output: 'out.mp4', encoder: 'hevc_nvenc' });
  assert.equal(nvenc[nvenc.indexOf('-b:v') + 1], '0');
  const x265 = buildFfmpegArgs({ analysis: noBitrate, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  assert.equal(x265[x265.indexOf('-crf') + 1], '23', 'x265 should fall back to CRF 23');
  assert.ok(!x265.includes('-b:v'), 'x265 should not set -b:v without a source bitrate');
});

test('libx265 path contains software options and hvc1 tag', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const joined = args.join(' ');
  assert.ok(args.includes('libx265'));
  assert.ok(joined.includes('-tag:v hvc1'));
  assert.ok(joined.includes('-preset medium'));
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

test('targetHeight overrides the scale filter height (default stays 720)', () => {
  const hd = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265', targetHeight: 1080 });
  const hdVf = hd[hd.indexOf('-vf') + 1];
  assert.ok(hdVf.includes("scale=w='floor(iw*1080/ih/16+0.5)*16':h=1080"), `expected scale to 1080, got: ${hdVf}`);

  const def = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265' });
  const defVf = def[def.indexOf('-vf') + 1];
  assert.ok(defVf.includes("scale=w='floor(iw*720/ih/16+0.5)*16':h=720"), `expected default scale to 720, got: ${defVf}`);
});

test('scale width is rounded to the nearest multiple of 16 for NVENC alignment', () => {
  // The scale expression must round the proportional width to a multiple of 16
  // so NVENC never receives an unaligned width (e.g. 2542 from a 2546x1082 source).
  for (const targetHeight of [720, 1080]) {
    const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'hevc_nvenc', targetHeight });
    const vf = args[args.indexOf('-vf') + 1];
    assert.ok(
      vf.includes(`floor(iw*${targetHeight}/ih/16+0.5)*16`),
      `expected 16-aligned width expression for target ${targetHeight}, got: ${vf}`,
    );
    assert.ok(vf.includes(`h=${targetHeight}`), `expected fixed height ${targetHeight}, got: ${vf}`);
  }
});