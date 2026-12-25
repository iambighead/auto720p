import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Recursively collect .mp4 files under root.
 * - case-insensitive .mp4 match
 * - skips files already ending in .265.mp4 (idempotent re-runs)
 * - skips symlinks (files and directories) to avoid loops
 * - returns sorted absolute paths
 * readdir is injectable for tests.
 */
export async function scanMp4Files(root, { readdir = fs.readdir } = {}) {
  const results = [];

  async function walk(dir) {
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
        await walk(full);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.mp4') && !lower.endsWith('.265.mp4')) {
          results.push(full);
        }
      }
    }
  }

  await walk(root);
  return results.sort();
}