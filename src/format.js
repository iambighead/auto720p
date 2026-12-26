const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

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