const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const COLOR = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
};

/**
 * Terminal UI: colors, spinner, progress bar, status lines.
 * The writable stream and timer are injectable for tests.
 * Colors auto-disable when the stream is not a TTY or NO_COLOR is set.
 */
export function createUi({
  stream = process.stdout,
  isTTY = Boolean(stream.isTTY),
  colorEnabled = isTTY && !process.env.NO_COLOR,
  columns = stream.columns,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  const c = (color, text) => (colorEnabled ? `${COLOR[color]}${text}${COLOR.reset}` : text);

  // Trim `text` so that text + reserved fits the terminal width, suffixing an
  // ellipsis when it had to be cut. No-op when the width is unknown.
  function fitLabel(text, reserved) {
    if (!Number.isFinite(columns) || columns <= 0) return text;
    const max = columns - reserved;
    if (text.length <= max) return text;
    if (max <= 0) return '';
    if (max < 3) return '...'.slice(0, max);
    return `${text.slice(0, max - 3)}...`;
  }

  let spinnerTimer = null;
  let spinnerFrame = 0;
  let spinnerText = '';

  function clearLine() {
    if (isTTY) stream.write('\r\x1b[K');
  }

  function writeLine(text) {
    clearLine();
    stream.write(`${text}\n`);
  }

  return {
    color: c,

    info(text) {
      writeLine(`${c('cyan', 'i')} ${text}`);
    },

    /** Per-file result line. state: done | failed | skipped | queued | plain */
    status(label, state, detail = '') {
      const map = {
        done: ['green', '✓'],
        failed: ['red', '✗'],
        skipped: ['yellow', '–'],
        queued: ['green', '√'],
        plain: [null, '.'],
      };
      const [color, icon] = map[state] ?? ['dim', '·'];
      const suffix = detail ? ` ${c('dim', detail)}` : '';
      const marker = color ? c(color, icon) : icon;
      // marker + space, plus the " detail" suffix when present.
      const reserved = detail ? 3 + detail.length : 2;
      writeLine(`${marker} ${fitLabel(label, reserved)}${suffix}`);
    },

    startSpinner(text) {
      this.stopSpinner();
      spinnerText = text;
      // Non-TTY: no animation (frames would pile up when piped). Status and
      // progress lines carry the output instead.
      if (!isTTY) return;
      spinnerFrame = 0;
      const draw = () => {
        clearLine();
        stream.write(`${c('cyan', FRAMES[spinnerFrame])} ${text}`);
        spinnerFrame = (spinnerFrame + 1) % FRAMES.length;
      };
      draw();
      spinnerTimer = setIntervalFn(draw, 80);
    },

    updateSpinner(text) {
      spinnerText = text;
    },

    stopSpinner() {
      if (spinnerTimer !== null) {
        clearIntervalFn(spinnerTimer);
        spinnerTimer = null;
        clearLine();
      }
    },

    /** Render a progress bar string for fraction 0..1. */
    progressBar(fraction, width = 30) {
      const clamped = Math.min(1, Math.max(0, fraction));
      const filled = Math.round(clamped * width);
      const bar = '█'.repeat(filled) + '░'.repeat(width - filled);
      const pct = (clamped * 100).toFixed(1).padStart(5);
      return `[${bar}] ${pct}%`;
    },

    /** In-place progress line (TTY) or throttled plain line. */
    progress(label, fraction, eta = '') {
      // space + 39-char bar, plus the " eta" suffix when present.
      const reserved = 40 + (eta ? eta.length + 1 : 0);
      const text = `${fitLabel(label, reserved)} ${this.progressBar(fraction)}${eta ? ` ${eta}` : ''}`;
      if (isTTY) {
        clearLine();
        stream.write(text);
      } else {
        // non-TTY: only print milestones to avoid flooding
        if (fraction >= 1) writeLine(text);
      }
    },

    progressDone() {
      if (isTTY) clearLine();
    },

    summary({ converted, skipped, failed }) {
      writeLine('');
      writeLine(c('bold', 'Summary'));
      writeLine(`  ${c('green', 'converted')}: ${converted}`);
      writeLine(`  ${c('yellow', 'skipped')}  : ${skipped}`);
      writeLine(`  ${c('red', 'failed')}    : ${failed}`);
    },
  };
}