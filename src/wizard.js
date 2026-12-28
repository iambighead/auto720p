import readline from 'node:readline';
import { parseSize, formatBytes } from './format.js';

/**
 * Step-by-step configuration wizard (`-w` / `--wizard`).
 *
 * Asks about each option that was NOT already supplied on the command line or
 * via an environment variable, one question at a time — a guided workflow, not
 * the cursor-driven selection screen of `--interactive`. Every question shows a
 * short explanation of what the option does and a default; pressing Enter
 * accepts the default. Options already provided are skipped entirely.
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

  const ask = (prompt) => {
    output.write(prompt);
    if (lineQueue.length > 0) return Promise.resolve(lineQueue.shift());
    if (closed) return Promise.resolve('');
    return new Promise((resolve) => { waitingResolve = resolve; });
  };

  // Each question: key into config, the prompt, a one-line explanation, the
  // default shown in brackets, whether it is already provided (skip), and a
  // parser turning the typed answer into a config value. `parse` may return
  // { retry: message } to re-ask with an error instead of accepting.
  const questions = [
    {
      key: 'folder',
      prompt: 'Folder to scan',
      explain: 'Root folder to scan recursively for .mp4/.mkv videos.',
      defaultLabel: () => cwd,
      provided: () => Boolean(config.folder),
      parse: (answer) => answer.trim() || cwd,
    },
    {
      key: 'minSize',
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
      prompt: 'Full HD mode?',
      explain: 'Only queue videos taller than 1080p and transcode them to 1080p instead of 720p.',
      defaultLabel: () => 'no',
      provided: () => config.fullHd === true,
      parse: (answer) => yesNo(answer, false),
    },
    {
      key: 'mirror',
      prompt: 'Mirror mode?',
      explain: 'Re-encode at the original resolution (no downscaling, no frame-rate cap), H.265 + MP3 only.',
      defaultLabel: () => 'no',
      provided: () => config.mirror === true,
      parse: (answer) => yesNo(answer, false),
    },
    {
      key: 'interactive',
      prompt: 'Choose videos interactively?',
      explain: 'After scanning, pick which queued videos to process before any encoding starts.',
      defaultLabel: () => 'no',
      provided: () => config.interactive === true,
      parse: (answer) => yesNo(answer, false),
    },
    {
      key: 'remove',
      prompt: 'Remove original files?',
      explain: 'Delete each original after its conversion passes every check. By default originals are kept.',
      defaultLabel: () => 'no',
      provided: () => config.remove === true,
      parse: (answer) => yesNo(answer, false),
    },
    {
      key: 'debug',
      prompt: 'Debug output?',
      explain: 'Print the full ffmpeg command per attempt, plus active-switch notices and failure reasons.',
      defaultLabel: () => 'no',
      provided: () => config.debug === true,
      parse: (answer) => yesNo(answer, false),
    },
  ];

  output.write('\nauto720p setup wizard — press Enter to accept the default in [brackets].\n\n');

  for (const q of questions) {
    if (q.provided()) continue; // already supplied on the command line / env
    const def = q.defaultLabel();
    for (;;) {
      const answer = await ask(`${q.prompt} [${def}]\n  ${q.explain}\n  > `);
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