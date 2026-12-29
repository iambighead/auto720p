#!/usr/bin/env node
import { parseCliArgs, validateFolder, CliError, USAGE } from './cli.js';
import { run } from './run.js';
import { runWizard } from './wizard.js';
import { createUi } from './ui.js';
import { VERSION } from './version.js';

async function main() {
  const ui = createUi();
  try {
    const config = parseCliArgs(process.argv.slice(2), process.env);

    if (config.help) {
      process.stdout.write(`${USAGE}\n`);
      return 0;
    }

    if (config.version) {
      process.stdout.write(`auto720p v${VERSION}\n`);
      return 0;
    }

    // The app line is printed exactly once, here at the very start, for every
    // mode (wizard and normal alike); nothing downstream prints it.
    ui.title(`auto720p v${VERSION}`);

    // Guided setup: fill in any option not already provided before validating.
    if (config.wizard) {
      await runWizard(config);
    }

    await validateFolder(config.folder);

    const result = await run(config, { ui });
    return result.failed > 0 ? 1 : 0;
  } catch (err) {
    if (err instanceof CliError) {
      process.stderr.write(`${err.message}\n`);
    } else {
      process.stderr.write(`fatal: ${err.message}\n`);
    }
    return 1;
  }
}

// Set process.exitCode and let the event loop drain instead of calling
// process.exit(): abrupt exit can truncate buffered stdout when it is a pipe
// (e.g. `auto720p ... | tee log`), losing the final summary. The reject arm is
// a safety net for anything thrown outside main's try (e.g. createUi).
main().then(
  (code) => { process.exitCode = code; },
  (err) => {
    process.stderr.write(`fatal: ${err.message}\n`);
    process.exitCode = 1;
  },
);