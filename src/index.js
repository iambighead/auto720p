#!/usr/bin/env node
import { parseCliArgs, validateFolder, CliError, USAGE } from './cli.js';
import { run } from './run.js';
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

main().then((code) => process.exit(code));