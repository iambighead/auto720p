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

/**
 * Strip ANSI escape sequences and C0/C1 control characters from a string so
 * untrusted text (e.g. a filename) cannot drive the terminal when it is
 * printed: no cursor moves, color/erase codes, or OSC 52 clipboard writes.
 * Newlines are kept. Applied to user-controlled data before it is embedded in
 * UI output; the UI's own escape sequences are added around it afterwards and
 * are never passed through here.
 */
export function sanitize(text) {
  return String(text)
    // OSC (e.g. OSC 52 clipboard): ESC ] ... terminated by BEL or ST.
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '')
    // DCS / SOS / PM / APC: ESC P/X/^/_ ... terminated by ST.
    .replace(/\x1b[PX^_][\s\S]*?\x1b\\/g, '')
    // CSI (e.g. color, erase, cursor): ESC [ params intermediates final.
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
    // Other ESC sequences: optional intermediates (0x20-0x2f) then a final
    // byte (0x30-0x7e), e.g. ESC c reset, ESC M, ESC ( B charset selection.
    .replace(/\x1b[\x20-\x2f]*[\x30-\x7e]/g, '')
    // Remaining C0 controls (except \n), DEL, and C1 controls.
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '');
}