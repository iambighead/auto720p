import fs from 'node:fs';

/**
 * Register cleanup for interruption signals (Ctrl+C / SIGTERM).
 *
 * When a signal arrives while a conversion is in flight, the half-written
 * output file is removed (so a broken `.265.mp4` / `.265.mkv` is never left
 * behind), a
 * notice is printed so the user knows, and the process exits with 130
 * (128 + SIGINT). `getPartialOutput` returns the output path currently being
 * written, or null when nothing is being written.
 *
 * `outputComplete` (optional) reports whether the output is already fully
 * written — encoding finished, verification running. In that case the file is
 * not partial, so it is preserved and a "manual check required" notice is
 * printed instead of deleting it.
 *
 * `stopChild` (optional) halts the in-flight encoder before the file is
 * removed. `unlink`, `write`, and `exit` are injectable for tests. Returns a
 * function that removes the handlers.
 */
export function registerSignalCleanup({
  getPartialOutput,
  stopChild,
  outputComplete = () => false,
  unlink = fs.unlinkSync,
  // stderr, not stdout: process.exit can drop buffered stdout writes when
  // stdout is a pipe, and this notice is a diagnostic anyway.
  write = (msg) => process.stderr.write(msg),
  exit = (code) => process.exit(code),
  signals = ['SIGINT', 'SIGTERM'],
} = {}) {
  const registered = [];

  for (const signal of signals) {
    const handler = () => {
      // Stop the encoder first so it is not still writing when we unlink.
      if (typeof stopChild === 'function') stopChild();
      const partial = getPartialOutput();
      if (partial) {
        if (outputComplete()) {
          // Encoding is done; we were verifying. The file is complete, so keep
          // it and ask for a manual check rather than deleting good work.
          write(`\ninterrupted — verification incomplete; output file preserved, manual check required: ${partial}\n`);
        } else {
          try {
            unlink(partial);
            write(`\ninterrupted — removed partial output: ${partial}\n`);
          } catch {
            // Best effort: the file may be missing or already removed.
          }
        }
      }
      exit(130);
    };
    process.on(signal, handler);
    registered.push({ signal, handler });
  }

  return () => {
    for (const { signal, handler } of registered) process.off(signal, handler);
  };
}