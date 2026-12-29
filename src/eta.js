/**
 * ETA estimation from a stream of progress fractions.
 *
 * The processing rate is measured over a recent sliding window of
 * (timestamp, fraction) samples, so the estimate adapts when the rate
 * changes (e.g. a slow intro scene followed by fast scenes). It falls back
 * to the overall average rate when the window is too short or stalled.
 *
 * `now` is injectable for deterministic tests.
 */
export function createEtaTracker({ now = () => Date.now(), windowMs = 4000 } = {}) {
  const samples = [];
  let startTime = null;

  return {
    /**
     * Record a progress update (fraction 0..1).
     * Returns estimated milliseconds remaining, or null when the estimate is
     * not yet meaningful (below the 2% threshold, or no usable rate).
     */
    update(fraction) {
      const t = now();
      if (startTime === null) startTime = t;
      samples.push({ t, fraction });
      // Keep only the recent window; always retain the newest sample.
      while (samples.length > 1 && t - samples[0].t > windowMs) {
        samples.shift();
      }

      if (fraction <= 0.02) return null;

      // Rate = fraction processed per millisecond, from the recent window.
      let rate;
      if (samples.length >= 2) {
        const first = samples[0];
        const last = samples[samples.length - 1];
        const dt = last.t - first.t;
        const df = last.fraction - first.fraction;
        if (dt > 0 && df > 0) rate = df / dt;
      }
      // Fallback: overall average rate since the first sample.
      if (rate === undefined) {
        const elapsed = t - startTime;
        if (elapsed <= 0 || fraction <= 0) return null;
        rate = fraction / elapsed;
      }
      if (rate <= 0) return null;

      return (1 - fraction) / rate;
    },

    /** Clear all state (e.g. before converting the next file). */
    reset() {
      samples.length = 0;
      startTime = null;
    },
  };
}

/**
 * Format milliseconds as a compact duration string with no suffix:
 * - < 1 minute  -> "<1 min"
 * - < 1 hour    -> "N min"
 * - >= 1 hour   -> "Hh" or "Hh Mm" (the minutes are omitted when zero)
 * Returns '' for null/invalid/negative input. This is the single formatting
 * rule shared by the time-left estimate, the elapsed time, and the total time.
 */
export function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 60000) return '<1 min';
  const totalMinutes = Math.round(ms / 60000);
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

/**
 * Format milliseconds as a human-readable "time left" string, optionally
 * prefixed with the elapsed time so far (same duration formatting as
 * `formatDuration`):
 * - no elapsed -> "<1 min left" / "5 min left" / "1h 10m left"
 * - elapsed    -> "5 min elapsed, 8 min left" / "1h 5m elapsed, 30 min left"
 * Returns '' for null/invalid/negative `ms` (an invalid elapsed is ignored).
 */
export function formatEta(ms, elapsedMs) {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  const elapsed = formatDuration(elapsedMs);
  const prefix = elapsed ? `${elapsed} elapsed, ` : '';
  return `${prefix}${formatDuration(ms)} left`;
}