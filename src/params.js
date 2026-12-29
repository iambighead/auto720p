import { formatBytes } from './format.js';

/**
 * Canonical one-line description for each configurable parameter — the single
 * source of truth shared by the wizard's provided-params list and the --debug
 * switch list, so both render the same text and differ only by the i/d prefix.
 *
 * Every description ends with its CLI flag in parentheses, e.g. "original files
 * will be removed after conversion (--remove)". `heightThreshold` is derived
 * from `config.fullHd` exactly as run() computes it, so the fullhd/mirror lines
 * stay correct in both contexts.
 */
export function describeParam(key, config) {
  const heightThreshold = config.fullHd ? 1080 : 720;
  switch (key) {
    case 'folder':
      return `scanning ${config.folder} (--folder)`;
    case 'minSize':
      return `files below ${formatBytes(config.minSize)} are ignored (--size)`;
    case 'fullHd':
      return `selecting > ${heightThreshold}p video and transcode to ${heightThreshold}p (--fullhd)`;
    case 'mirror':
      return `mirror mode: re-encoding at the original resolution (H.265 + MP3 only, no downscaling), selecting videos at or above ${heightThreshold}p (--mirror)`;
    case 'exRegex':
      return `excluding names matching: ${(config.exRegex ?? []).join(', ')} (--exregex)`;
    case 'remove':
      return 'original files will be removed after conversion (--remove)';
    case 'interactive':
      return 'interactive mode: choose which videos to process after scanning (--interactive)';
    case 'debug':
      return 'debug output enabled (--debug)';
    default:
      return '';
  }
}