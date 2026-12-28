import readline from 'node:readline';
import path from 'node:path';
import { formatBytes } from './format.js';
import { sanitize } from './util.js';
import { VERSION } from './version.js';

const DEFAULT_PAGE_SIZE = 10;

/**
 * Interactive cursor-based selection over the queued videos. Every video
 * starts selected; the cursor opts items back out.
 *
 * Keys:
 *   Up / Down    move the cursor; it wraps around the whole list
 *   Left / Right jump to the previous / next page
 *   Space        toggle the video under the cursor
 *   a            select all
 *   n            select none
 *   Enter        confirm and start processing
 *   q / Ctrl+C   quit without processing
 *
 * Resolves with the kept subset of `jobs`, or null on quit.
 * `input`/`output`/`pageSize` are injectable for tests. On a TTY the input is
 * read as raw keypresses; otherwise (tests / piped input) whole lines are
 * decoded into the same key events.
 */
export function selectFromQueue(jobs, {
  input = process.stdin,
  output = process.stdout,
  pageSize = DEFAULT_PAGE_SIZE,
} = {}) {
  return new Promise((resolve) => {
    const total = jobs.length;
    const selected = new Set(jobs.map((_, i) => i)); // everything is queued by default
    let cursor = 0;
    let page = 0;
    let settled = false;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    // Match ui.js: colour only on a TTY and when NO_COLOR is unset.
    const colorOn = Boolean(output.isTTY) && !process.env.NO_COLOR;
    const green = (text) => (colorOn ? `\x1b[32m${text}\x1b[0m` : text);
    const bold = (text) => (colorOn ? `\x1b[1m${text}\x1b[0m` : text);

    const rl = readline.createInterface({ input, output });

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (input.isTTY && typeof input.setRawMode === 'function' && input.isRaw) {
        input.setRawMode(false);
      }
      rl.close();
      resolve(value);
    };

    const clampPage = () => {
      page = Math.max(0, Math.min(totalPages - 1, page));
    };

    function render() {
      const start = page * pageSize;
      const end = Math.min(start + pageSize, total);
      const lines = [];
      lines.push(bold(`auto720p v${VERSION}`));
      lines.push('');
      lines.push(`Queued videos — ${selected.size}/${total} selected  (page ${page + 1}/${totalPages})`);
      lines.push('');
      for (let i = start; i < end; i += 1) {
        const job = jobs[i];
        const mark = selected.has(i) ? `[${green('√')}]` : '[ ]';
        const pointer = i === cursor ? '>' : ' ';
        const height = job.analysis?.video?.height ?? '?';
        const size = formatBytes(job.analysis?.sizeBytes);
        const meta = size ? `${height}p / ${size}` : `${height}p`;
        lines.push(` ${pointer} ${mark} ${String(i + 1).padStart(3)}. ${sanitize(path.basename(job.file))} (${meta})`);
      }
      lines.push('');
      lines.push(' [space] toggle . [↵ ] process . [<-/->] page . [a]ll . [n]one . [q]uit');
      // Clear the screen and redraw so moving/toggling feels in-place.
      output.write('\x1b[2J\x1b[H');
      output.write(`${lines.join('\n')}\n`);
    }

    function handleKey(str, key) {
      const name = key?.name;
      if (name === 'up') {
        cursor = (cursor - 1 + total) % total;
        page = Math.floor(cursor / pageSize);
        return render();
      }
      if (name === 'down') {
        cursor = (cursor + 1) % total;
        page = Math.floor(cursor / pageSize);
        return render();
      }
      if (name === 'left') {
        page -= 1;
        clampPage();
        cursor = page * pageSize;
        return render();
      }
      if (name === 'right') {
        page += 1;
        clampPage();
        cursor = page * pageSize;
        return render();
      }
      if (name === 'space' || str === ' ') {
        if (selected.has(cursor)) selected.delete(cursor);
        else selected.add(cursor);
        return render();
      }
      if (str === 'a') {
        for (let i = 0; i < total; i += 1) selected.add(i);
        return render();
      }
      if (str === 'n') {
        selected.clear();
        return render();
      }
      if (str === 'q' || (name === 'c' && key.ctrl)) {
        return finish(null);
      }
      if (name === 'return' || name === 'enter') {
        return finish(jobs.filter((_, i) => selected.has(i)));
      }
      // Any other key is ignored.
    }

    if (input.isTTY) {
      readline.emitKeypressEvents(input, rl);
      if (typeof input.setRawMode === 'function') input.setRawMode(true);
      input.on('keypress', handleKey);
    } else {
      // Non-TTY: decode each line into key events so tests can drive the UI.
      rl.on('line', (line) => {
        for (const key of decodeLine(line)) handleKey(key.str, key.key);
      });
    }

    // EOF (piped/closed input) is treated as a quit so we never hang.
    rl.on('close', () => finish(null));

    render();
  });
}

const ARROWS = {
  '\x1b[A': { name: 'up' },
  '\x1b[B': { name: 'down' },
  '\x1b[C': { name: 'right' },
  '\x1b[D': { name: 'left' },
};

/**
 * Split a non-TTY input line into { str, key } events, recognising arrow-key
 * escape sequences, space, and letters. readline has already stripped the line
 * terminator, so an empty line means the Enter key. Used only when stdin is
 * not a TTY.
 */
function decodeLine(line) {
  if (line === '') return [{ str: '\r', key: { name: 'return' } }];
  const events = [];
  let i = 0;
  while (i < line.length) {
    const arrow = ARROWS[line.slice(i, i + 3)];
    if (arrow) {
      events.push({ str: line.slice(i, i + 3), key: arrow });
      i += 3;
      continue;
    }
    const ch = line[i];
    i += 1;
    if (ch === '\r' || ch === '\n') {
      // Line terminators are handled by readline's splitting; skip them.
      continue;
    }
    if (ch === ' ') {
      events.push({ str: ' ', key: { name: 'space' } });
    } else {
      events.push({ str: ch, key: { name: ch } });
    }
  }
  return events;
}