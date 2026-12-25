import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');

fs.mkdirSync(dist, { recursive: true });

// 1. Bundle all ESM sources into a single CommonJS file.
//    SEA embeds one script; node: builtins stay external.
const mainPath = path.join(dist, 'sea-main.cjs');
await build({
  entryPoints: [path.join(root, 'src', 'index.js')],
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'cjs',
  outfile: mainPath,
  sourcemap: false,
});
console.log('bundled src -> dist/sea-main.cjs');

// 2. Write the SEA config for the built-in --build-sea workflow (Node >= 25.5).
//    This generates the blob AND injects it into a copy of the node binary,
//    avoiding the external postject tool entirely.
const outBin = path.join(dist, process.platform === 'win32' ? 'auto720p.exe' : 'auto720p');
const seaConfig = {
  main: mainPath,
  mainFormat: 'commonjs',
  output: outBin,
  disableExperimentalSEAWarning: true,
};
const seaConfigPath = path.join(root, 'sea-config.json');
fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));

// 3. Build the single executable with node's built-in flag.
execFileSync(process.execPath, ['--build-sea', seaConfigPath], { stdio: 'inherit' });

console.log(`\nBuilt single-file executable: ${outBin}`);
console.log(`Run it with: ${outBin} --folder <path>`);