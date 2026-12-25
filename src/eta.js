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
 * Format milliseconds as a human-readable "time left" string.
 * - < 1 minute  -> "<1 min left"
 * - < 1 hour    -> "N minute(s) left"
 * - >= 1 hour   -> "H hour(s)[ M minute(s)] left"
 * Returns '' for null/invalid/negative input.
 */
export function formatEta(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 60000) return '<1 min left';
  const totalMinutes = Math.round(ms / 60000);
  if (totalMinutes < 60) {
    return `${totalMinutes} minute${totalMinutes === 1 ? '' : 's'} left`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const h = `${hours} hour${hours === 1 ? '' : 's'}`;
  const m = minutes > 0 ? ` ${minutes} minute${minutes === 1 ? '' : 's'}` : '';
  return `${h}${m} left`;
}