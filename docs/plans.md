# auto720p — Implementation Plan

Each iteration ends with `npm test` passing before any commit
(per project rules). Commits use conventional-commit prefixes.

## Iteration 0 — Scaffold

**Tasks**

- `git init`, set local user `iambighead` / `iambighead168@gmail.com`.
- Add remote `origin` → `ssh://git@gittps.xier.site:bighead/auto720p.git`.
- `package.json`: `"type": "module"`, engines `node >= 26`, scripts:
  - `test`: `node --test test/`
  - `start`: `node src/index.js`
  - `build:sea`: `node scripts/build-sea.mjs` (added in iteration 8)
- `.gitignore`: `node_modules/`, `dist/`, `*.sea`, `*.blob`.
- Commit docs.

**Tests:** none yet (no code).

## Iteration 1 — CLI parsing (`src/cli.js`)

**Tasks**

- Implement `parseCliArgs(argv, env)` using `node:util` `parseArgs`:
  - `--folder` / `-f` (required), `--ffmpeg`, `--ffprobe`.
  - Env fallbacks: `AUTO720P_FOLDER`, `AUTO720P_FFMPEG`, `AUTO720P_FFPROBE`.
  - Defaults `ffmpeg` / `ffprobe` when neither given.
  - Throw `CliError(message, usage)` on missing folder or unknown args.
- Implement `validateFolder(folder)` existence/is-directory check.

**Tests (`test/cli.test.js`)**

- parses all three params from argv.
- falls back to env vars when argv omits them.
- CLI wins over env.
- defaults applied when neither present.
- throws on missing `--folder`, on unknown parameter.
- usage text mentions all parameters.

## Iteration 2 — Scanner (`src/scanner.js`)

**Tasks**

- `scanMp4Files(root, { readdir = fs.promises.readdir })`:
  recursive walk, collect `*.mp4` (case-insensitive), skip names already
  ending in `.265.mp4`, skip symlinked dirs/files, sorted output.

**Tests (`test/scanner.test.js`)**

- fixture tree in a temp dir: nested dirs, mixed extensions, uppercase
  `.MP4`, a `.265.mp4` file, a symlink.
- asserts exact sorted result list; empty dir → `[]`; missing dir → error.

## Iteration 3 — Probe (`src/probe.js`)

**Tasks**

- `analyzeVideo(file, { ffprobePath, spawn })`:
  run `ffprobe -v error -show_entries stream=index,codec_type,codec_name,width,height,pix_fmt,channels,sample_rate -show_entries format=duration -of json <file>`,
  parse JSON into the `Analysis` shape (design §6.3); reject on failure / no
  video stream.
- Shared fake-spawn test helper in `test/helpers/fake-spawn.js`.

**Tests (`test/probe.test.js`)**

- returns full analysis from canned JSON (video, audio streams, subtitles,
  duration).
- rejects when ffprobe exits non-zero (error includes stderr).
- rejects when JSON has no video stream.
- asserts exact argv passed to spawn (no shell).

## Iteration 4 — Queue (`src/queue.js`)

**Tasks**

- `createQueue()`: `add`, `process(handler)` sequential FIFO, per-job
  result records `{ job, status: 'done'|'failed', error }`, handler failure
  does not abort.

**Tests (`test/queue.test.js`)**

- processes in insertion order, one at a time (assert via concurrency
  counter in fake handler).
- failing job recorded, queue continues.
- empty queue → no handler calls.

## Iteration 5 — Command builder + converter (`src/ffmpegArgs.js`, `src/converter.js`)

**Tasks**

- `outputPathFor(input)` → `input + '.265.mp4'` (pure).
- `buildFfmpegArgs({ analysis, input, output, encoder })` (pure, design
  §6.5.2 decision rules): lanczos scale filter, NVENC option block vs
  libx265 option block, audio copy-vs-transcode from analysis, `-map
  0:v:0 -map 0:a? -sn`, `-movflags +faststart`, `-f mp4`.
- Encoder detection: `detectEncoder({ ffmpegPath, spawn })` runs
  `ffmpeg -hide_banner -encoders`, returns `hevc_nvenc` if listed else
  `libx265`.
- `convertTo720p(input, output, { ffmpegPath, spawn, onProgress, durationMs,
  encoder })`: builds argv via `buildFfmpegArgs`, appends
  `-progress pipe:1 -nostats -y`, parses progress stdout into 0..1
  fraction; resolve on exit 0; reject with stderr tail otherwise.

**Tests**

- `test/ffmpegArgs.test.js`:
  - NVENC path contains `hevc_nvenc`, `-pix_fmt nv12`, `-cq 23`,
    `-multipass fullres`, lanczos flags, `-tag:v` absent.
  - libx265 path contains `libx265`, `-tag:v hvc1`, `-crf 23`, NVENC
    options absent.
  - audio copy when analysis says source audio is mp3; `libmp3lame -b:a
    192k` otherwise.
  - `-map 0:v:0 -map 0:a? -sn -movflags +faststart -f mp4` always present;
    input/output positions correct.
- `test/converter.test.js`:
  - `outputPathFor` cases (spaces, unicode, already-suffixed).
  - fake spawn emitting progress lines → `onProgress` called with increasing
    fractions ending at 1.
  - exit 0 resolves; exit 1 rejects with stderr included.
  - `detectEncoder` picks `hevc_nvenc` when listed, `libx265` otherwise.

## Iteration 6 — Verifier (`src/verifier.js`)

**Tasks**

- `verifyOutput(input, output, { ffmpegPath, spawn, stat })`:
  decode check `ffmpeg -v error -i <output> -f null -` (stderr must be empty,
  exit 0) + size comparison via injectable `stat`.
  Returns `{ ok, reasons }`.

**Tests (`test/verifier.test.js`)**

- ok when decode clean and output smaller.
- not ok when ffmpeg writes stderr (corrupt).
- not ok when output larger or equal.
- both reasons reported together when both fail.

## Iteration 7 — UI + orchestration (`src/ui.js`, `src/run.js`, `src/index.js`)

**Tasks**

- `ui.js`: color helpers (TTY/`NO_COLOR` aware), spinner with injectable
  timer, `progressBar(fraction, width)`, `status(label, state)` lines.
- `run.js`: full pipeline per design §6.8 with all collaborators injected;
  summary output; exit code.
- `index.js`: wire `parseCliArgs` → `run`, print usage on `CliError`.

**Tests**

- `test/ui.test.js`: color off when not TTY / `NO_COLOR`; progress bar
  rendering at 0, 0.5, 1; spinner frames advance with fake timer.
- `test/run.test.js`: end-to-end with fakes —
  - mixed tree (≤720p skipped, >720p converted+verified+original deleted);
  - failed conversion keeps original, recorded in summary;
  - failed verification keeps original;
  - summary counts correct; exit code 1 when any failure.

## Iteration 8 — SEA build + README

**Tasks**

- `scripts/build-sea.mjs`: bundle ESM sources to a single CJS file with
  `esbuild` (devDependency), write `sea-config.json`, then run Node's
  built-in `node --build-sea` to generate and inject the blob in one step
  (no `postject`), output `dist/auto720p`.
- README: usage, CLI params, env vars, build instructions, assumptions.

**Tests**

- Manual smoke check: `dist/auto720p --help` runs and a real folder converts
  end-to-end (documented in README; not part of `npm test`).

## Iteration 9 — Hardening pass

- Review edge cases from design §11 against tests; add missing ones.
- `npm test` all green, final commit.

## Commit sequence

1. `docs: add initial design and implementation plan` (iteration 0)
2. `feat: cli argument parsing` (iteration 1)
3. `feat: recursive mp4 scanner` (iteration 2)
4. `feat: ffprobe resolution probe` (iteration 3)
5. `feat: sequential job queue` (iteration 4)
6. `feat: attribute-driven ffmpeg command builder and converter` (iteration 5)
7. `feat: output integrity verifier` (iteration 6)
8. `feat: terminal ui and pipeline orchestration` (iteration 7)
9. `feat: sea build script and readme` (iteration 8)
10. `test: edge case hardening` (iteration 9)