/**
 * Pure builder: turns a probe Analysis into a full ffmpeg argv.
 * No command is hardcoded — switches are chosen from the analyzed attributes.
 *
 * Decision rules (docs/designs.md §6.5.2):
 * - lanczos scale filter to the target height (720 by default), width rounded
 *   to the nearest multiple of 16 so NVENC never rejects odd dimensions,
 *   frame rate capped at 30fps. Mirror mode (targetHeight null) omits the
 *   video filter entirely: the output keeps the source's exact resolution and
 *   frame rate and only the codecs change.
 * - video bitrate targeted at the source bitrate (when known)
 * - hevc_nvenc option block vs libx265 option block depending on encoder
 * - audio: copy when source is already mp3, else transcode to mp3 192k
 * - map first video + all audio streams; subtitles are preserved: an MKV
 *   source stays MKV and every subtitle stream is copied verbatim (ASS
 *   styling and bitmap subs survive); an MP4 source stays MP4 with text subs
 *   converted to mov_text, unless a bitmap/unknown sub forces MKV
 * - always +faststart (MP4 only), mp4 muxer unless MKV is required
 */
const FPS_CAP = 30;

// Subtitle codecs the MP4 muxer can hold as text (converted to mov_text).
// Verified with ffmpeg n9.1: subrip and ass mux into MP4 via -c:s mov_text.
// Anything else — bitmap subs (hdmv_pgs_subtitle, dvd_subtitle, dvb_subtitle)
// or an unknown codec — cannot go into MP4 at all, so those files are muxed
// to MKV instead and the subtitle streams are copied verbatim (MKV holds
// every subtitle codec, so nothing is lost and ASS styling survives).
const MP4_TEXT_SUBTITLE_CODECS = new Set(['subrip', 'ssa', 'ass', 'mov_text', 'webvtt', 'text']);

/**
 * True when the output must use an MKV container:
 *  - the source is MKV (by extension — the scanner only collects .mp4/.mkv):
 *    MKV in, MKV out, so ASS styling and any subtitle type pass through
 *    verbatim; or
 *  - the source is MP4 but carries a bitmap/unknown subtitle stream MP4
 *    cannot hold, so MKV is the only way to preserve it.
 */
export function needsMkvContainer(analysis, input) {
  if (typeof input === 'string' && input.toLowerCase().endsWith('.mkv')) return true;
  const subtitles = analysis?.subtitles ?? [];
  return subtitles.some((s) => !MP4_TEXT_SUBTITLE_CODECS.has(s.codec));
}

export function buildFfmpegArgs({ analysis, input, output, encoder, targetHeight = 720, lookahead = 48 }) {
  const video = analysis.video ?? {};
  // Mirror mode (targetHeight null): no video filter at all — the output keeps
  // the source's exact resolution and frame rate; only the codecs change.
  // Otherwise: cap the frame rate at 30fps. Only resample when the source is
  // faster than the cap (or its rate is unknown, so the cap can be enforced);
  // sources at or below 30fps pass through untouched rather than being
  // upsampled. Width is rounded to the nearest multiple of 16
  // (floor(x/16+0.5)*16): NVENC HEVC rejects scaled widths that are not
  // 16-aligned (e.g. an unusual 2546x1082 source scales to 2542, which fails
  // with EINVAL). Standard resolutions are already 16-aligned, so this is a
  // no-op for them.
  let vf = null;
  if (targetHeight !== null) {
    const scaleFilter = `scale=w='floor(iw*${targetHeight}/ih/16+0.5)*16':h=${targetHeight}:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp`;
    const frameRate = video.frameRate;
    const needsFpsCap = frameRate == null || frameRate > FPS_CAP;
    vf = needsFpsCap
      ? `${scaleFilter},fps=fps=${FPS_CAP}:round=near`
      : scaleFilter;
  }

  const args = [
    '-nostdin',
    '-i', input,
  ];
  if (vf !== null) args.push('-vf', vf);

  // Target a video bitrate similar to the source when the probe found one.
  const sourceBitRate = Number.isFinite(video.bitRate) && video.bitRate > 0
    ? Math.round(video.bitRate)
    : null;

  if (encoder === 'hevc_nvenc') {
    args.push(
      '-pix_fmt', 'nv12',
      '-rc', 'vbr',
      '-c:v', 'hevc_nvenc',
      '-preset', 'p7',
      '-cq', '23',
      '-qmin', '22',
      '-qmax', '30',
      // Target the source bitrate so the output stays close to it; fall back
      // to 0 (quality-only VBR) when the probe could not determine one.
      '-b:v', sourceBitRate !== null ? String(sourceBitRate) : '0',
      '-rc-lookahead', String(lookahead),
      '-temporal-aq', '1',
      '-spatial-aq', '1',
      '-multipass', 'fullres',
    );
  } else {
    args.push(
      '-pix_fmt', 'yuv420p',
      '-c:v', 'libx265',
      '-tag:v', 'hvc1',
      '-preset', 'medium',
    );
    if (sourceBitRate !== null) {
      // Target the source bitrate (ABR) so the output stays close to it.
      args.push('-b:v', String(sourceBitRate));
    } else {
      // No source bitrate known: fall back to constant-rate-factor quality.
      args.push('-crf', '23');
    }
  }

  // Audio: copy when source audio is already mp3, otherwise transcode.
  const audioCodecs = (analysis.audio ?? []).map((a) => a.codec);
  const allMp3 = audioCodecs.length > 0 && audioCodecs.every((c) => c === 'mp3');
  if (allMp3) {
    args.push('-c:a', 'copy');
  } else {
    args.push('-c:a', 'libmp3lame', '-b:a', '192k');
  }

  // Stream mapping: first video + all audio always. Subtitles are preserved
  // when the source has them: an MKV source (or an MP4 source whose subs MP4
  // cannot hold) muxes to MKV and every subtitle stream is copied verbatim —
  // ASS styling included. An MP4 source with text-only subs converts them to
  // mov_text. With no subtitle streams the mapping stays selective and -sn
  // keeps data/attachment streams out.
  const subtitles = analysis.subtitles ?? [];
  const mkv = needsMkvContainer(analysis, input);
  args.push('-map', '0:v:0', '-map', '0:a?');
  if (subtitles.length > 0) {
    args.push('-map', '0:s?', '-c:s', mkv ? 'copy' : 'mov_text');
  } else {
    args.push('-sn');
  }
  // +faststart is an MP4/MOV muxer option; it is meaningless for MKV.
  if (!mkv) args.push('-movflags', '+faststart');
  args.push('-f', mkv ? 'matroska' : 'mp4', output);

  return args;
}