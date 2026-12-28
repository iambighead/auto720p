import { parseArgs } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseSize } from './format.js';
import { VERSION } from './version.js';

export class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
  }
}

export const USAGE = `auto720p — re-encode MP4/MKV videos above 720p to H.265

Usage:
  auto720p -w                                  (guided setup wizard)
  auto720p --folder <path> [--ffmpeg <path>] [--ffprobe <path>] [--exclude <dir>] [-x <pattern>] [-s <size>] [-i] [-r] [-fhd] [-m] [-d]

Parameters:
  -w, --wizard    Guided setup: answer a short series of questions (folder,
                  size, mode, …) to build the configuration. Press Enter to
                  accept each default. Options you already pass on the command
                  line are skipped. A good starting point for new users.
  -f, --folder    Root folder to scan recursively for .mp4/.mkv files (required
                  unless --wizard is used)
      --ffmpeg    Path to ffmpeg binary (default: ffmpeg from PATH)
      --ffprobe   Path to ffprobe binary (default: ffprobe from PATH)
      --exclude   Directory to skip while scanning; repeatable. Absolute or
                  relative to the current folder.
  -x, --exregex   Skip files and folders whose name matches this glob pattern;
                  repeatable. Only * (any run of characters) and ? (one
                  character) are wildcards; everything else is literal. The
                  whole name must match (e.g. *.out.mk4 matches aaa.out.mk4
                  but not abcout.mk4). A matching folder is skipped with
                  everything beneath it.
  -s, --size      Skip videos smaller than this size; they are not probed or
                  queued. Suffix G for gigabytes, M for megabytes (e.g. 2G, 500M).
  -i, --interactive
                  After scanning, pick which queued videos to process
  -r, --remove    Remove the original files after conversion. By default the
                  originals are kept; with --remove an original is deleted
                  only after the output passes every check (the size check
                  applies only with --remove)
  -fhd, --fullhd
                  Only queue videos taller than 1080p and transcode them to
                  1080p instead of 720p
  -m, --mirror    Mirror mode: re-encode at the original resolution (no
                  downscaling, no frame-rate cap) with H.265 video and MP3
                  audio only. Queueing becomes inclusive: videos at or above
                  the threshold (720p, or 1080p with --fullhd) are processed
  -d, --debug     Print the full ffmpeg command for each conversion
  -v, --version   Show the version and exit
  -h, --help      Show this help

Environment variables (used when the matching parameter is omitted):
  AUTO720P_FOLDER, AUTO720P_FFMPEG, AUTO720P_FFPROBE`;

/**
 * Parse CLI arguments with env-var fallback. Pure: takes argv and env,
 * returns config or throws CliError. `cwd` (injectable for tests) anchors
 * relative --exclude paths.
 */
export function parseCliArgs(argv, env = {}, cwd = process.cwd()) {
  // -fhd is a multi-char alias for --fullhd. parseArgs shorts are single-char
  // only (-f is --folder), so rewrite the alias before parsing.
  const args = argv.map((a) => (a === '-fhd' ? '--fullhd' : a));
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        wizard: { type: 'boolean', short: 'w' },
        folder: { type: 'string', short: 'f' },
        ffmpeg: { type: 'string' },
        ffprobe: { type: 'string' },
        exclude: { type: 'string', multiple: true },
        exregex: { type: 'string', short: 'x', multiple: true },
        size: { type: 'string', short: 's' },
        interactive: { type: 'boolean', short: 'i' },
        remove: { type: 'boolean', short: 'r' },
        fullhd: { type: 'boolean' },
        mirror: { type: 'boolean', short: 'm' },
        debug: { type: 'boolean', short: 'd' },
        version: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
    }));
  } catch (err) {
    throw new CliError(`${err.message}\n\n${USAGE}`);
  }

  if (values.help) return { help: true };
  if (values.version) return { version: true };

  const wizard = Boolean(values.wizard);
  const folder = values.folder ?? env.AUTO720P_FOLDER;
  // --folder is required unless the wizard will ask for it.
  if (!folder && !wizard) {
    throw new CliError(`missing required parameter: --folder\n\n${USAGE}`);
  }

  let minSize = null;
  if (values.size !== undefined) {
    minSize = parseSize(values.size);
    if (minSize === null) {
      throw new CliError(`invalid --size value: "${values.size}" (use e.g. 2G or 500M)\n\n${USAGE}`);
    }
  }

  return {
    help: false,
    version: false,
    wizard,
    folder,
    ffmpeg: values.ffmpeg ?? env.AUTO720P_FFMPEG ?? 'ffmpeg',
    ffprobe: values.ffprobe ?? env.AUTO720P_FFPROBE ?? 'ffprobe',
    exclude: (values.exclude ?? []).map((dir) => path.resolve(cwd, dir)),
    exRegex: values.exregex ?? [],
    minSize,
    interactive: Boolean(values.interactive),
    remove: Boolean(values.remove),
    fullHd: Boolean(values.fullhd),
    mirror: Boolean(values.mirror),
    debug: Boolean(values.debug),
  };
}

/**
 * Validate that folder exists and is a directory. stat is injectable for tests.
 */
export async function validateFolder(folder, { stat = fs.stat } = {}) {
  let stats;
  try {
    stats = await stat(folder);
  } catch {
    throw new CliError(`folder not found: ${folder}`);
  }
  if (!stats.isDirectory()) {
    throw new CliError(`not a directory: ${folder}`);
  }
}