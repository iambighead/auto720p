const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

const SIZE_UNITS = { G: 1024 ** 3, M: 1024 ** 2 };

/**
 * Human-readable file size, e.g. 2.3 GB -> "2.3GB", 54 MB -> "54MB".
 * Uses 1024-based units, one decimal place (a trailing ".0" is dropped), and
 * returns null for missing/invalid input so callers can omit the size.
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return null;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = Math.round(value * 10) / 10;
  const num = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${num}${UNITS[unit]}`;
}

/**
 * Parse a size string like "2G" (gigabytes) or "500M" (megabytes) into bytes.
 * The unit is case-insensitive and an optional space before it is allowed.
 * Returns null for missing/invalid input (no unit, non-numeric, negative).
 */
export function parseSize(input) {
  if (typeof input !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)\s*([GgMm])$/.exec(input.trim());
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  return value * SIZE_UNITS[match[2].toUpperCase()];
}

/**
 * Build the "(old -> new)" size detail for a result line. Returns
 * "(old -> new)" when both sizes are known, "(old)" when only the original is
 * known (e.g. a failed conversion), or "" when neither is known.
 *
 * When the new size is bigger than the original, `color('red', newStr)` is
 * used to highlight it (pass `ui.color`; defaults to no coloring).
 */
export function formatSizeDetail(oldBytes, newBytes, color = (name, text) => text) {
  const oldStr = formatBytes(oldBytes);
  const newStr = formatBytes(newBytes);
  if (oldStr && newStr) {
    const shown = newBytes > oldBytes ? color('red', newStr) : newStr;
    return `(${oldStr} -> ${shown})`;
  }
  if (oldStr) return `(${oldStr})`;
  return '';
}