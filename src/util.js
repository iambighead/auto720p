/**
 * Small helpers shared across modules.
 */

/**
 * Return the last `lines` lines of `text` (e.g. an ffmpeg/ffprobe stderr
 * capture), trimmed. Returns '' for empty or whitespace-only input. Shared by
 * the probe, converter, and verifier so error tails stay consistent.
 */
export function tail(text, lines = 5) {
  const t = String(text).trim();
  if (!t) return '';
  return t.split('\n').slice(-lines).join('\n');
}