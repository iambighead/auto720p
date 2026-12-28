import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Glob-style name matching for --exregex: only `*` (any run of characters,
 * including none) and `?` (exactly one character) are wildcards; every other
 * character — including regex metacharacters like `.` `[` `{` — is literal.
 * The whole name must match (anchored). Pure and dependency-free.
 */
export function matchesGlob(name, pattern) {
  // Escape every regex metacharacter except * and ?, then turn the remaining
  // * and ? into wildcards.
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${source}$`).test(name);
}

/**
 * Recursively collect .mp4 and .mkv files under root.
 * - case-insensitive .mp4 / .mkv match
 * - skips files already ending in .265.mp4 / .265.mkv (idempotent re-runs;
 *   the converted output is always .265.mp4, or .265.mkv when the source's
 *   bitmap subtitles force an MKV container, regardless of source extension)
 * - skips symlinks (files and directories) to avoid loops
 * - skips directories listed in `exclude` (and anything beneath them);
 *   exclude entries may be absolute or relative to the current folder
 * - skips files and directories whose name matches any `exRegex` glob pattern
 *   (matchesGlob: `*` and `?` wildcards only); a matching directory is pruned
 *   with everything beneath it
 * - returns sorted absolute paths
 * readdir is injectable for tests.
 */
export async function scanMp4Files(root, { readdir = fs.readdir, exclude = [], exRegex = [] } = {}) {
  const results = [];
  const absRoot = path.resolve(root);
  const excludeDirs = exclude.map((dir) => path.resolve(dir));

  const isExcluded = (dir) => {
    const abs = path.resolve(dir);
    return excludeDirs.some((ex) => abs === ex || abs.startsWith(`${ex}${path.sep}`));
  };
  const matchesExRegex = (name) => exRegex.some((pattern) => matchesGlob(name, pattern));

  async function walk(dir) {
    if (isExcluded(dir)) return; // excluded directory (or beneath one): skip
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable directory: skip silently
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (matchesExRegex(entry.name)) continue; // pruned with everything beneath
        await walk(full);
      } else if (entry.isFile()) {
        if (matchesExRegex(entry.name)) continue;
        const lower = entry.name.toLowerCase();
        const isVideo = lower.endsWith('.mp4') || lower.endsWith('.mkv');
        // Skip both converted-output shapes (.265.mp4, and .265.mkv for
        // bitmap-subtitle sources) so re-runs stay idempotent.
        if (isVideo && !lower.endsWith('.265.mp4') && !lower.endsWith('.265.mkv')) {
          results.push(full);
        }
      }
    }
  }

  await walk(absRoot);
  return results.sort();
}