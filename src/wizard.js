import readline from 'node:readline';
import { parseSize, formatBytes } from './format.js';
import { sanitize } from './util.js';
import { VERSION } from './version.js';

/**
 * Step-by-step configuration wizard (`-w` / `--wizard`).
 *
 * Asks about each option that was NOT already supplied on the command line or
 * via an environment variable, one question at a time — a guided workflow, not
 * the cursor-driven selection screen of `--interactive`. Every question shows a
 * short explanation of what the option does and a default in [brackets].
 * Options already provided are skipped entirely.
 *
 * Text questions (folder, size) are answered by typing and pressing Enter.
 * Yes/no questions can be answered with a single keypress — `y` or `n` — on a
 * terminal (no Enter needed); Enter still accepts the default. On a non-TTY
 * (piped input / tests) yes/no questions fall back to typing y/n + Enter.
 *
 * Questions run in a deliberate order: what to scan (folder), which files to
 * consider (size), how to transcode (fullhd, mirror), what to do with the
 * results (interactive selection, remove originals), and finally diagnostics
 * (debug).
 *
 * `input`/`output`/`cwd` are injectable for tests. Resolves with the completed
 * config object (the same object, mutated in place).
 */
export async function runWizard(config, {
  input = process.stdin,
  output = process.stdout,
  cwd = process.cwd(),
} = {}) {
  const rl = readline.createInterface({ input, output });
  const isTTY = Boolean(input.isTTY) && typeof input.setRawMode === 'function';
  // Keypress events let yes/no questions react to a single y/n press. They are
  // only meaningful on a TTY; on a pipe the line handler below is used instead.
  if (isTTY) readline.emitKeypressEvents(input, rl);

  // Lines are buffered as they arrive and consumed one per question, so a
  // batched/piped input (all lines in one chunk) is never dropped. If stdin
  // closes first, the remaining questions fall back to their defaults.
  const lineQueue = [];
  let waitingResolve = null;
  let closed = false;

  rl.on('line', (line) => {
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = null;
      resolve(line);
    } else {
      lineQueue.push(line);
    }
  });
  rl.on('close', () => {
    closed = true;
    if (waitingResolve) {
      const resolve = waitingResolve;
      waitingResolve = null;
      resolve('');
    }
  });

  // Line-based answer (text questions, and yes/no on a non-TTY).
  const askLine = (prompt) => {
    output.write(prompt);
    if (lineQueue.length > 0) return Promise.resolve(lineQueue.shift());
    if (closed) return Promise.resolve('');
    return new Promise((resolve) => { waitingResolve = resolve; });
  };

  // Single-keypress answer for yes/no questions on a TTY: y/n answer
  // immediately, Enter accepts the default (empty string). Raw mode is on only
  // for the duration of the question, then restored, so text questions keep
  // normal line editing.
  const askKey = (prompt) => new Promise((resolve) => {
    output.write(prompt);
    input.setRawMode(true);
    const onKey = (str, key) => {
      const name = key && key.name;
      let answer = null;
      if (name === 'return' || name === 'enter') answer = '';
      else if (str === 'y' || str === 'Y') answer = 'y';
      else if (str === 'n' || str === 'N') answer = 'n';
      if (answer === null) return; // ignore any other key
      input.setRawMode(false);
      input.removeListener('keypress', onKey);
      // Move to the next line: the keypress is echoed in place (raw mode has
      // no auto-newline), so without this the next prompt would run into it.
      output.write('\n');
      resolve(answer);
    };
    input.on('keypress', onKey);
  });

  // Each question: key into config, the prompt, a one-line explanation, the
  // default shown in brackets, whether it is already provided (skip), whether
  // it is a yes/no question (single-keypress on a TTY), and a parser turning
  // the answer into a config value. `parse` may return { retry: message } to
  // re-ask with an error instead of accepting.
  const questions = [
    {
      key: 'folder',
      label: 'Folder',
      prompt: 'Folder to scan',
      explain: 'Root folder to scan recursively for .mp4/.mkv videos.',
      defaultLabel: () => cwd,
      provided: () => Boolean(config.folder),
      parse: (answer) => answer.trim() || cwd,
    },
    {
      key: 'minSize',
      label: 'Min size',
      prompt: 'Minimum file size',
      explain: 'Skip videos smaller than this (e.g. 2G, 500M). Empty processes all.',
      defaultLabel: () => 'all',
      provided: () => config.minSize !== null,
      parse: (answer) => {
        const trimmed = answer.trim();
        if (trimmed === '') return null;
        const bytes = parseSize(trimmed);
        if (bytes === null) return { retry: `  invalid size "${trimmed}" — use e.g. 2G or 500M, or leave empty for all.` };
        return bytes;
      },
    },
    {
      key: 'fullHd',
      label: 'Full HD',
      prompt: 'Full HD mode?',
      explain: 'Only queue videos taller than 1080p and transcode them to 1080p instead of 720p.',
      defaultLabel: () => 'no',
      yesNo: true,
      provided: () => config.fullHd === true,
      parse: (answer) => yesNo(answer, false),
    },
    {
      key: 'mirror',
      label: 'Mirror',
      prompt: 'Mirror mode?',
      explain: 'Re-encode at the original resolution (no downscaling, no frame-rate cap), H.265 + MP3 only.',
      defaultLabel: () => 'no',
      yesNo: true,
      provided: () => config.mirror === true,
      parse: (answer) => yesNo(answer, false),
    },
    {
      key: 'interactive',
      label: 'Interactive',
      prompt: 'Choose videos interactively?',
      explain: 'After scanning, pick which queued videos to process before any encoding starts.',
      defaultLabel: () => 'no',
      yesNo: true,
      provided: () => config.interactive === true,
      parse: (answer) => yesNo(answer, false),
    },
    {
      key: 'remove',
      label: 'Remove originals',
      prompt: 'Remove original files?',
      explain: 'Delete each original after its conversion passes every check. By default originals are kept.',
      defaultLabel: () => 'no',
      yesNo: true,
      provided: () => config.remove === true,
      parse: (answer) => yesNo(answer, false),
    },
    {
      key: 'debug',
      label: 'Debug',
      prompt: 'Debug output?',
      explain: 'Print the full ffmpeg command per attempt, plus active-switch notices and failure reasons.',
      defaultLabel: () => 'no',
      yesNo: true,
      provided: () => config.debug === true,
      parse: (answer) => yesNo(answer, false),
    },
  ];

  // App name, then a blank line. Every newline is embedded in its chunk (never
  // a standalone write): the TTY keypress test counts standalone '\n' writes,
  // which must come only from askKey's post-keypress newline.
  output.write(`auto720p v${VERSION}\n\n`);
  // Single merged help line, then a blank line separating it from the list.
  output.write('Wizard mode - Yes/No questions: press y or n. Enter keeps the default.\n\n');

  // Options already supplied on the command line / env are listed as info
  // lines — always shown (not just with --debug) — so the user sees what the
  // wizard will skip. The blank line above separates the list from the help
  // line; the list and its trailing blank line go in one chunk (no standalone
  // '\n'). The `i` marker is cyan on a TTY, matching ui.info.
  const provided = questions.filter((q) => q.provided());
  if (provided.length > 0) {
    const colorOn = Boolean(output.isTTY) && !process.env.NO_COLOR;
    const marker = colorOn ? '\x1b[36mi\x1b[0m' : 'i';
    const lines = provided.map((q) => `${marker} ${sanitize(providedText(q, config))}`);
    output.write(`${lines.join('\n')}\n\n`);
  }

  for (const q of questions) {
    if (q.provided()) continue; // already supplied on the command line / env
    const def = q.defaultLabel();
    const prompt = `${q.prompt} [${def}]\n  ${q.explain}\n  > `;
    for (;;) {
      // Yes/no questions take a single keypress on a TTY; everything else (and
      // yes/no on a non-TTY) is line-based.
      const answer = q.yesNo && isTTY ? await askKey(prompt) : await askLine(prompt);
      const result = q.parse(answer);
      if (result && typeof result === 'object' && 'retry' in result) {
        output.write(`${result.retry}\n`);
        continue; // re-ask the same question
      }
      config[q.key] = result;
      break;
    }
  }

  rl.close();
  return config;
}

/** Parse a yes/no answer; empty falls back to `fallback`. Invalid re-asks. */
function yesNo(answer, fallback) {
  const trimmed = answer.trim();
  if (trimmed === '') return fallback;
  if (/^(y|yes)$/i.test(trimmed)) return true;
  if (/^(n|no)$/i.test(trimmed)) return false;
  return { retry: '  please answer y or n (or leave empty for the default).' };
}

/**
 * "Label: value" for an already-provided option, shown in the wizard's
 * provided-params list. Booleans render as yes/no and the size as human-
 * readable bytes; the label is distinct from the question-form `prompt`.
 */
function providedText(q, config) {
  const value = config[q.key];
  if (typeof value === 'boolean') return `${q.label}: ${value ? 'yes' : 'no'}`;
  if (q.key === 'minSize') return `${q.label}: ${formatBytes(value)}`;
  return `${q.label}: ${value}`;
}