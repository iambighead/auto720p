import { sanitize } from './util.js';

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
 *
 * The terminal width is read live from the stream, so an in-progress line
 * re-fits when the terminal is resized (a `resize` listener redraws it).
 * Pass `columns` to pin a fixed width instead (used by tests).
 */
export function createUi({
  stream = process.stdout,
  isTTY = Boolean(stream.isTTY),
  colorEnabled = isTTY && !process.env.NO_COLOR,
  columns,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  const c = (color, text) => (colorEnabled ? `${COLOR[color]}${text}${COLOR.reset}` : text);

  // Current terminal width: the pinned `columns` when given, else read live so
  // a resize is picked up on the next draw.
  const getWidth = () => (Number.isFinite(columns) ? columns : stream.columns);

  // Trim `text` so that text + reserved fits the terminal width, suffixing an
  // ellipsis when it had to be cut. No-op when the width is unknown.
  function fitLabel(text, reserved) {
    const width = getWidth();
    if (!Number.isFinite(width) || width <= 0) return text;
    const max = width - reserved;
    if (text.length <= max) return text;
    if (max <= 0) return '';
    if (max < 3) return '...'.slice(0, max);
    return `${text.slice(0, max - 3)}...`;
  }

  let spinnerTimer = null;
  let spinnerFrame = 0;
  let spinnerText = '';
  let spinnerSuffix = ''; // optional text appended after the spinner label (e.g. "  42%")
  let currentProgress = null; // { label, fraction, eta } while a bar is showing

  // Redraw the in-progress line (if any) at the current width; used on resize.
  function redrawActive() {
    if (!isTTY) return;
    if (currentProgress) renderProgress();
    else if (spinnerTimer !== null) stream.write(`${c('cyan', FRAMES[spinnerFrame])} ${spinnerText}${spinnerSuffix}`);
  }

  if (isTTY && typeof stream.on === 'function') {
    stream.on('resize', redrawActive);
  }

  /** Render a progress bar string for fraction 0..1. */
  function renderBar(fraction, width = 30) {
    const clamped = Math.min(1, Math.max(0, fraction));
    const filled = Math.round(clamped * width);
    const bar = '█'.repeat(filled) + '░'.repeat(width - filled);
    const pct = (clamped * 100).toFixed(1).padStart(5);
    return `[${bar}] ${pct}%`;
  }

  // Draw the current progress line: in-place on a TTY, milestone-only otherwise.
  function renderProgress() {
    const { label, fraction, eta } = currentProgress;
    if (fraction === null) {
      // Indeterminate: the source duration is unknown, so there is no fraction
      // to show. Cycle a frame on each update as an activity indicator instead.
      const frame = FRAMES[spinnerFrame % FRAMES.length];
      spinnerFrame = (spinnerFrame + 1) % FRAMES.length;
      const text = `${fitLabel(label, 40)} ${c('cyan', frame)}`;
      if (isTTY) {
        clearLine();
        stream.write(text);
      }
      return;
    }
    // space + 39-char bar, plus the " eta" suffix when present.
    const reserved = 40 + (eta ? eta.length + 1 : 0);
    const text = `${fitLabel(label, reserved)} ${renderBar(fraction)}${eta ? ` ${eta}` : ''}`;
    if (isTTY) {
      clearLine();
      stream.write(text);
    } else if (fraction >= 1) {
      writeLine(text);
    }
  }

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
      writeLine(`${c('cyan', 'i')} ${sanitize(text)}`);
    },

    /** Debug line: same style as info but with a "d" marker (used by --debug). */
    debug(text) {
      writeLine(`${c('cyan', 'd')} ${sanitize(text)}`);
    },

    /** A blank line (no marker), used to separate output blocks. */
    blank() {
      writeLine('');
    },

    /** Standalone title line (no "i" prefix), e.g. the program name.
     *  Followed by a blank line so the header is visually separated. */
    title(text) {
      writeLine(c('bold', sanitize(text)));
      writeLine('');
    },

    /** Per-file scan line. state: failed | queued | plain */
    status(label, state, detail = '') {
      const map = {
        failed: ['red', '✗'],
        queued: ['green', '√'],
        plain: [null, '.'],
      };
      const [color, icon] = map[state] ?? ['dim', '·'];
      // detail can be an untrusted error message (which embeds the file path),
      // so sanitize it. Unlike result's detail it never carries trusted color
      // codes, so stripping escapes here is safe.
      const safeDetail = sanitize(detail);
      const suffix = safeDetail ? ` ${c('dim', safeDetail)}` : '';
      const marker = color ? c(color, icon) : icon;
      // marker + space, plus the " detail" suffix when present.
      const reserved = safeDetail ? 3 + safeDetail.length : 2;
      writeLine(`${marker} ${fitLabel(sanitize(label), reserved)}${suffix}`);
    },

    /**
     * Per-file result line printed as each job finishes, e.g.
     *   "1 - √ aaaa.mp4 (10GB -> 2.5GB)"  on success,
     *   "2 - x bbb.mp4 (5GB)"             on failure.
     * `num` is right-aligned (space-padded) to the width of `total` so the
     * column lines up regardless of how many jobs there are.
     */
    result(num, total, ok, label, detail = '') {
      const width = String(total).length;
      const padded = String(num).padStart(width);
      const marker = ok ? c('green', '√') : c('red', 'x');
      const suffix = detail ? ` ${c('dim', detail)}` : '';
      // padded num + " - " + marker + space, plus the " detail" suffix. Use the
      // visible length (ANSI stripped) so embedded color codes don't over-trim.
      const visible = detail.replace(/\x1b\[[0-9;]*m/g, '');
      const reserved = width + 5 + (detail ? 1 + visible.length : 0);
      writeLine(`${padded} - ${marker} ${fitLabel(sanitize(label), reserved)}${suffix}`);
    },

    startSpinner(text) {
      this.stopSpinner();
      spinnerText = sanitize(text);
      spinnerSuffix = '';
      // Non-TTY: no animation (frames would pile up when piped). Status and
      // progress lines carry the output instead.
      if (!isTTY) return;
      spinnerFrame = 0;
      const draw = () => {
        clearLine();
        stream.write(`${c('cyan', FRAMES[spinnerFrame])} ${spinnerText}${spinnerSuffix}`);
        spinnerFrame = (spinnerFrame + 1) % FRAMES.length;
      };
      draw();
      spinnerTimer = setIntervalFn(draw, 80);
    },

    stopSpinner() {
      if (spinnerTimer !== null) {
        clearIntervalFn(spinnerTimer);
        spinnerTimer = null;
        clearLine();
      }
    },

    /**
     * Finalize the active spinner as a settled "i" info line: stop the
     * animation and print `text` as a normal info line. Used for the scan
     * line, which spins while scanning and settles into an info line once
     * the scan completes. On a non-TTY the spinner never drew, so this just
     * prints the info line.
     */
    spinnerToInfo(text) {
      if (spinnerTimer !== null) {
        clearIntervalFn(spinnerTimer);
        spinnerTimer = null;
      }
      this.info(text);
    },

    /** In-place progress line (TTY) or throttled plain line. */
    progress(label, fraction, eta = '') {
      currentProgress = { label: sanitize(label), fraction, eta };
      renderProgress();
    },

    /**
     * Indeterminate progress line for when the source duration is unknown and
     * no fraction can be computed. Shows the label with a cycling frame as an
     * activity indicator (TTY only; nothing is drawn when piped).
     */
    progressIndeterminate(label) {
      currentProgress = { label: sanitize(label), fraction: null, eta: '' };
      renderProgress();
    },

    /**
     * Append a percentage suffix to the active spinner's line (e.g.
     * "⠋ verifying movie.mkv.265.mkv  42%"). Used by the verification step,
     * which keeps the spinner spinning while showing decode progress; with no
     * progress info the suffix is never set and the plain spinner line shows.
     * No-op when the spinner is not active (non-TTY).
     */
    spinnerProgress(fraction) {
      const pct = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`.padStart(4);
      spinnerSuffix = ` ${pct}`;
      if (isTTY && spinnerTimer !== null) {
        clearLine();
        stream.write(`${c('cyan', FRAMES[spinnerFrame])} ${spinnerText}${spinnerSuffix}`);
      }
    },

    progressDone() {
      currentProgress = null;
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