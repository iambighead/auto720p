import readline from 'node:readline';
import path from 'node:path';

const DEFAULT_PAGE_SIZE = 10;

/**
 * Interactive selection over the queued videos.
 *
 * Shows a paginated list; the user toggles individual videos (by number),
 * jumps pages (n/p), selects all/none, then confirms (y) or quits (q).
 * All items start selected.
 *
 * Resolves with the subset of `jobs` the user kept, or null if they quit.
 * `input`/`output`/`pageSize` are injectable for tests.
 */
export function selectFromQueue(jobs, {
  input = process.stdin,
  output = process.stdout,
  pageSize = DEFAULT_PAGE_SIZE,
} = {}) {
  return new Promise((resolve) => {
    const selected = new Set(jobs.map((_, i) => i));
    let page = 0;
    let settled = false;
    const totalPages = Math.max(1, Math.ceil(jobs.length / pageSize));

    const rl = readline.createInterface({ input, output });

    const finish = (value) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(value);
    };

    function render() {
      const start = page * pageSize;
      const end = Math.min(start + pageSize, jobs.length);
      const lines = [];
      lines.push(`Queued videos — ${selected.size}/${jobs.length} selected  (page ${page + 1}/${totalPages})`);
      lines.push('');
      for (let i = start; i < end; i += 1) {
        const job = jobs[i];
        const mark = selected.has(i) ? '[x]' : '[ ]';
        const height = job.analysis?.video?.height ?? '?';
        lines.push(`  ${mark} ${String(i + 1).padStart(3)}. ${path.basename(job.file)} (${height}p)`);
      }
      lines.push('');
      lines.push('  <n> toggle   n/p page   all/none   y process   q quit');
      // Clear the screen and redraw so toggling/paging feels in-place.
      output.write('\x1b[2J\x1b[H');
      output.write(`${lines.join('\n')}\n`);
      rl.setPrompt('> ');
      rl.prompt();
    }

    rl.on('line', (raw) => {
      const inputLine = raw.trim().toLowerCase();

      if (inputLine === 'q' || inputLine === 'quit') return finish(null);
      if (inputLine === 'y' || inputLine === 'yes') {
        return finish(jobs.filter((_, i) => selected.has(i)));
      }
      if (inputLine === 'n') {
        page = Math.min(totalPages - 1, page + 1);
        return render();
      }
      if (inputLine === 'p') {
        page = Math.max(0, page - 1);
        return render();
      }
      if (inputLine === 'all') {
        jobs.forEach((_, i) => selected.add(i));
        return render();
      }
      if (inputLine === 'none') {
        selected.clear();
        return render();
      }
      if (/^\d+$/.test(inputLine)) {
        const idx = Number.parseInt(inputLine, 10) - 1;
        if (idx >= 0 && idx < jobs.length) {
          if (selected.has(idx)) selected.delete(idx);
          else selected.add(idx);
        }
        return render();
      }
      // Unrecognized input: ignore and redraw.
      render();
    });

    // EOF (piped/closed input) is treated as a quit so we never hang.
    rl.on('close', () => finish(null));

    render();
  });
}