import { parseArgs } from 'node:util';
import fs from 'node:fs/promises';

export class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
  }
}

export const USAGE = `auto720p — re-encode MP4 videos above 720p to H.265

Usage:
  auto720p --folder <path> [--ffmpeg <path>] [--ffprobe <path>]

Parameters:
  -f, --folder    Root folder to scan recursively for .mp4 files (required)
      --ffmpeg    Path to ffmpeg binary (default: ffmpeg from PATH)
      --ffprobe   Path to ffprobe binary (default: ffprobe from PATH)
  -h, --help      Show this help

Environment variables (used when the matching parameter is omitted):
  AUTO720P_FOLDER, AUTO720P_FFMPEG, AUTO720P_FFPROBE`;

/**
 * Parse CLI arguments with env-var fallback. Pure: takes argv and env,
 * returns config or throws CliError.
 */
export function parseCliArgs(argv, env = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        folder: { type: 'string', short: 'f' },
        ffmpeg: { type: 'string' },
        ffprobe: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
    }));
  } catch (err) {
    throw new CliError(`${err.message}\n\n${USAGE}`);
  }

  if (values.help) return { help: true };

  const folder = values.folder ?? env.AUTO720P_FOLDER;
  if (!folder) {
    throw new CliError(`missing required parameter: --folder\n\n${USAGE}`);
  }

  return {
    help: false,
    folder,
    ffmpeg: values.ffmpeg ?? env.AUTO720P_FFMPEG ?? 'ffmpeg',
    ffprobe: values.ffprobe ?? env.AUTO720P_FFPROBE ?? 'ffprobe',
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