import fs from 'node:fs';

/**
 * Register cleanup for interruption signals (Ctrl+C / SIGTERM).
 *
 * When a signal arrives while a conversion is in flight, the half-written
 * output file is removed (so a broken `.265.mp4` is never left behind), a
 * notice is printed so the user knows, and the process exits with 130
 * (128 + SIGINT). `getPartialOutput` returns the output path currently being
 * written, or null when nothing is being written.
 *
 * `stopChild` (optional) halts the in-flight encoder before the file is
 * removed. `unlink`, `write`, and `exit` are injectable for tests. Returns a
 * function that removes the handlers.
 */
export function registerSignalCleanup({
  getPartialOutput,
  stopChild,
  unlink = fs.unlinkSync,
  write = (msg) => process.stdout.write(msg),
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
        try {
          unlink(partial);
          write(`\ninterrupted — removed partial output: ${partial}\n`);
        } catch {
          // Best effort: the file may be missing or already removed.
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