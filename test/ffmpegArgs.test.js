import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFfmpegArgs, needsMkvContainer } from '../src/ffmpegArgs.js';

const analysisMp3 = {
  durationMs: 10000,
  video: { width: 1920, height: 1080, bitRate: 5000000, frameRate: 60 },
  audio: [{ codec: 'mp3' }],
};

const analysisAac = {
  ...analysisMp3,
  audio: [{ codec: 'aac' }],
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

const withSubtitles = (codecs) => ({
  ...analysisAac,
  subtitles: codecs.map((codec) => ({ codec })),
});

test('text subtitles are preserved as mov_text in the MP4 output', () => {
  const args = buildFfmpegArgs({
    analysis: withSubtitles(['subrip', 'ass']),
    input: 'in.mp4',
    output: 'in.mp4.265.mp4',
    encoder: 'libx265',
  });
  const joined = args.join(' ');
  assert.ok(joined.includes('-map 0:s?'), 'subtitle streams must be mapped');
  assert.ok(joined.includes('-c:s mov_text'), 'text subs convert to MP4-native mov_text');
  assert.ok(!joined.includes('-sn'), '-sn must not drop the mapped subtitles');
  assert.ok(joined.includes('-movflags +faststart'));
  assert.ok(joined.endsWith('-f mp4 in.mp4.265.mp4'));
});

test('an MKV source stays MKV with subtitle streams copied verbatim', () => {
  // MKV in, MKV out: ASS styling (and any other subtitle type) passes
  // through untouched instead of being converted to mov_text.
  const args = buildFfmpegArgs({
    analysis: withSubtitles(['ass']),
    input: 'in.mkv',
    output: 'in.mkv.265.mkv',
    encoder: 'libx265',
  });
  const joined = args.join(' ');
  assert.ok(joined.includes('-map 0:s?'), 'subtitle streams must be mapped');
  assert.ok(joined.includes('-c:s copy'), 'MKV source: subs pass through verbatim');
  assert.ok(!joined.includes('-sn'));
  assert.ok(!joined.includes('-movflags'), 'faststart is an MP4-only option');
  assert.ok(joined.endsWith('-f matroska in.mkv.265.mkv'));
});

test('an MKV source with no subtitles still muxes to MKV', () => {
  const args = buildFfmpegArgs({
    analysis: analysisAac,
    input: 'in.mkv',
    output: 'in.mkv.265.mkv',
    encoder: 'libx265',
  });
  const joined = args.join(' ');
  assert.ok(joined.includes('-sn'), 'no subs: -sn keeps data/attachment streams out');
  assert.ok(joined.endsWith('-f matroska in.mkv.265.mkv'));
});

test('bitmap subtitles force an MKV output with subtitle streams copied', () => {
  const args = buildFfmpegArgs({
    analysis: withSubtitles(['subrip', 'hdmv_pgs_subtitle']),
    input: 'in.mkv',
    output: 'in.mkv.265.mkv',
    encoder: 'libx265',
  });
  const joined = args.join(' ');
  assert.ok(joined.includes('-map 0:s?'), 'subtitle streams must be mapped');
  assert.ok(joined.includes('-c:s copy'), 'MKV holds every subtitle codec: copy verbatim');
  assert.ok(!joined.includes('-sn'));
  assert.ok(!joined.includes('-movflags'), 'faststart is an MP4-only option');
  assert.ok(joined.endsWith('-f matroska in.mkv.265.mkv'));
});

test('an unknown subtitle codec is treated as non-MP4 and forces MKV', () => {
  const args = buildFfmpegArgs({
    analysis: withSubtitles(['some_future_codec']),
    input: 'in.mkv',
    output: 'in.mkv.265.mkv',
    encoder: 'libx265',
  });
  assert.ok(args.join(' ').endsWith('-f matroska in.mkv.265.mkv'));
});

test('needsMkvContainer reflects the source extension and subtitle codecs', () => {
  // MKV sources always stay MKV, with or without subtitles.
  assert.equal(needsMkvContainer({ subtitles: [] }, 'movie.mkv'), true);
  assert.equal(needsMkvContainer({}, 'movie.MKV'), true, 'extension match is case-insensitive');
  assert.equal(needsMkvContainer(withSubtitles(['ass']), 'movie.mkv'), true);
  // MP4 sources stay MP4 unless a subtitle codec MP4 cannot hold.
  assert.equal(needsMkvContainer({ subtitles: [] }, 'movie.mp4'), false);
  assert.equal(needsMkvContainer({}, 'movie.mp4'), false, 'missing subtitles field means no subs');
  assert.equal(needsMkvContainer(withSubtitles(['subrip', 'ass', 'mov_text', 'webvtt', 'ssa', 'text']), 'movie.mp4'), false);
  assert.equal(needsMkvContainer(withSubtitles(['subrip', 'hdmv_pgs_subtitle']), 'movie.mp4'), true);
  assert.equal(needsMkvContainer(withSubtitles(['dvd_subtitle']), 'movie.mp4'), true);
  assert.equal(needsMkvContainer(withSubtitles(['dvb_subtitle']), 'movie.mp4'), true);
  assert.equal(needsMkvContainer(withSubtitles([undefined]), 'movie.mp4'), true, 'unknown codec defaults to MKV');
  // Without an input path the decision falls back to the subtitle codecs.
  assert.equal(needsMkvContainer(withSubtitles(['subrip'])), false);
  assert.equal(needsMkvContainer(withSubtitles(['hdmv_pgs_subtitle'])), true);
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

test('mirror mode (targetHeight null) omits the video filter entirely', () => {
  // Mirror mode re-encodes at the source resolution: no scale filter and no
  // fps cap (the 60fps source is left untouched); only the codecs change.
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'libx265', targetHeight: null });
  const joined = args.join(' ');
  assert.ok(!args.includes('-vf'), `mirror mode must not pass -vf, got: ${joined}`);
  assert.ok(!joined.includes('scale='), 'no scale filter in mirror mode');
  assert.ok(!joined.includes('fps='), 'no fps cap in mirror mode');
  // The codecs still apply.
  assert.ok(args.includes('libx265'), 'video still re-encoded to H.265');
  assert.ok(args.includes('libmp3lame'), 'audio still transcoded to MP3');
});

test('mirror mode keeps the NVENC encoder options', () => {
  const args = buildFfmpegArgs({ analysis: analysisAac, input: 'in.mp4', output: 'out.mp4', encoder: 'hevc_nvenc', targetHeight: null });
  assert.ok(!args.includes('-vf'), 'no video filter in mirror mode');
  assert.ok(args.includes('hevc_nvenc'));
  assert.ok(args.includes('-rc-lookahead'), 'lookahead still applies');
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