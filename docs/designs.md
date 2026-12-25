# auto720p — Design

## 1. Overview

`auto720p` is a single-purpose CLI tool that scans a folder tree for MP4 videos,
re-encodes any video taller than 720p down to 720p using H.265 video and MP3
audio, verifies the result, and deletes the original only when the converted
file is proven intact and smaller.

The tool is written in plain JavaScript (ESM, no TypeScript) targeting
Node.js v26, and is packaged as a single Node SEA (Single Executable
Application) binary for deployment. Node 26's SEA supports ESM, so the source
can stay as native ESM modules bundled into one file.

## 2. Goals and non-goals

### Goals

- Recursively find `*.mp4` files under a user-specified folder.
- Detect resolution with `ffprobe`; enqueue files whose height is greater
  than 720 pixels.
- Process the queue strictly one video at a time (sequential).
- Re-encode with `ffmpeg`: H.265 video (`libx265`), MP3 audio
  (`libmp3lame`), output next to the original with a `.265.mp4` suffix.
- Verify each output: decodable/playable, and smaller than the original.
- Delete the original only after all checks pass.
- Good console UX: colors, spinners, progress bars, clear per-file status.
- Unit-testable design; every iteration ships with passing tests.
- Single-file SEA build for deployment.

### Non-goals

- No config file. All input comes from CLI parameters (with env var
  fallback).
- No logging framework or log files. Console output only.
- No parallelism, no resume/checkpoint, no watching for new files.
- No support for containers other than MP4, no audio codec selection,
  no quality tuning knobs.
- No multi-user or multi-instance safety (assumed single user, single
  instance at any given time).

## 3. Assumptions

- Node.js v26 is available for development; the SEA binary is self-contained.
- `ffmpeg` and `ffprobe` are installed and reachable via `PATH`, or their
  paths are supplied via CLI parameters / env vars.
- The program runs as a single user, and only one instance runs at a time.
- The job queue processes exactly one video at a time.
- Filesystem is writable in the scanned folders (needed to write outputs and
  delete originals).

## 4. Technology choices

| Concern            | Choice                                             | Why |
|--------------------|----------------------------------------------------|-----|
| Language           | JavaScript (ESM), no TypeScript                    | Required by project brief |
| Runtime            | Node.js v26                                        | Required; SEA supports ESM in v26 |
| CLI parsing        | `node:util` `parseArgs`                            | Stdlib, zero deps |
| Filesystem         | `node:fs/promises`                                 | Stdlib, async recursive scan |
| Process spawning   | `node:child_process` `spawn`                       | Stdlib; needed for ffmpeg/ffprobe |
| Terminal UI        | Hand-rolled ANSI helpers in `src/ui.js`            | Zero deps keeps SEA trivial; only colors, spinner, progress bar needed |
| Tests              | `node:test` + `node:assert`                        | Built-in runner, no deps |
| Packaging          | Node SEA (`sea-config.json` + `postject`)          | Single deployable binary |

Runtime dependencies: **zero**. This keeps the SEA bundle a single file with
no `node_modules` to embed, and keeps the build simple.

## 5. CLI interface

```
auto720p --folder <path> [--ffmpeg <path>] [--ffprobe <path>]
```

| Parameter   | Env var          | Required | Default | Meaning |
|-------------|------------------|----------|---------|---------|
| `--folder`  | `AUTO720P_FOLDER`| yes      | —       | Root folder to scan recursively |
| `--ffmpeg`  | `AUTO720P_FFMPEG`| no       | `ffmpeg`| Path to ffmpeg binary |
| `--ffprobe` | `AUTO720P_FFPROBE`| no      | `ffprobe`| Path to ffprobe binary |

Rules:

- CLI parameters take precedence over env vars; env vars over defaults.
- Unknown parameters, or missing `--folder`, print usage and exit with code 1.
- `--folder` must exist and be a directory; otherwise exit with code 1 and a
  clear message.

## 6. Module architecture

Plain ESM modules under `src/`, one concern per module, all pure functions
wherever possible. Side effects (spawning processes, touching the disk,
writing to the terminal) are isolated at the edges and injected where tests
need to substitute them.

```
src/
  index.js      entry point: parse args, wire modules, run pipeline
  cli.js        argument parsing + validation (pure)
  scanner.js    recursive MP4 discovery (fs injected)
  probe.js      ffprobe wrapper: resolution extraction (spawn injected)
  queue.js      FIFO job queue, sequential processing (pure)
  converter.js  ffmpeg re-encode + progress parsing (spawn injected)
  verifier.js   output integrity checks (spawn + fs injected)
  ui.js         terminal output: colors, spinner, progress bar (stream injected)
  run.js        orchestration: scan -> probe -> enqueue -> convert -> verify -> cleanup
test/
  *.test.js     one test file per module
```

### 6.1 `cli.js`

- `parseCliArgs(argv, env)` → `{ folder, ffmpeg, ffprobe }` or throws
  `CliError` with a usage message.
- Pure function: takes argv array and env object, returns config. Trivially
  unit-testable.

### 6.2 `scanner.js`

- `scanMp4Files(root, { readdir })` → sorted array of absolute file paths.
- Recursive via `readdir(dir, { withFileTypes: true })`; recurses into
  directories, collects entries whose name ends with `.mp4`
  (case-insensitive).
- `readdir` is injectable for tests; default is `fs.promises.readdir`.
- Symlinked directories are not followed (avoids loops); symlinked files are
  ignored.
- Results sorted by path for deterministic output and testability.

### 6.3 `probe.js`

- `getVideoHeight(file, { ffprobePath, spawn })` → `Promise<number>`.
- Runs:
  `ffprobe -v error -select_streams v:0 -show_entries stream=height -of json <file>`
- Parses JSON stdout, returns the height of the first video stream.
- Rejects with a descriptive error if ffprobe fails or no video stream exists.
- `spawn` is injectable; tests supply a fake that returns canned stdout.

### 6.4 `queue.js`

- `createQueue()` → `{ add(job), process(handler), size, results }`.
- FIFO array; `process` awaits the handler for each job in order, one at a
  time, collecting `{ job, status, error }` results. A failing job does not
  abort the queue; the error is recorded and reported at the end.
- Pure logic, fully unit-testable with a fake handler.

### 6.5 `converter.js`

- `convertTo720p(input, output, { ffmpegPath, spawn, onProgress })`.
- Runs:

  ```
  ffmpeg -y -hide_banner -nostdin -i <input> \
    -vf scale=-2:720 \
    -c:v libx265 -tag:v hvc1 \
    -c:a libmp3lame -b:a 192k \
    -progress pipe:1 -nostats <output>
  ```

  Notes:
  - `scale=-2:720` keeps aspect ratio, forces even width (H.265 requirement),
    caps height at 720. Only ever applied to files already known to be >720p.
  - `-tag:v hvc1` makes the H.265 stream playable by QuickTime/Apple tooling.
  - `-progress pipe:1` emits `key=value` lines on stdout; the module parses
    `out_time_ms` / `out_time` and the duration (obtained from the probe step
    or `ffprobe` format section) to compute a 0..1 fraction for `onProgress`.
  - `-nostdin` prevents ffmpeg from swallowing the parent's stdin.
- Output path = input path + `.265.mp4` (e.g. `movie.mp4` →
  `movie.mp4.265.mp4`), computed by `outputPathFor(input)` (pure, tested).
- Resolves on ffmpeg exit code 0; rejects with stderr tail on failure.
- If the output file already exists, it is overwritten (`-y`).

### 6.6 `verifier.js`

Two checks, both must pass:

1. **Integrity / playability** — full decode with no errors:
   `ffmpeg -v error -i <output> -f null -`
   Any stderr output or non-zero exit means corrupted/unplayable.
2. **Size** — `fs.stat(output).size < fs.stat(input).size`.

- `verifyOutput(input, output, { ffmpegPath, spawn, stat })` →
  `Promise<{ ok: boolean, reasons: string[] }>`.
- `spawn` and `stat` are injectable for tests.

### 6.7 `ui.js`

- Thin wrapper over an injectable writable stream (default `process.stdout`).
- Colors via ANSI escape codes, auto-disabled when the stream is not a TTY
  or `NO_COLOR` is set.
- Primitives:
  - `spinner` — start/stop/update; interval-based frame cycling
    (`⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏`); used during probing and verification.
  - `progressBar(fraction, width)` — renders `[####----] 42.0%`.
  - `status(label, state)` — per-file result lines with color:
    green `done`, red `failed`, yellow `skipped` (≤720p), cyan `info`.
- The timer used by the spinner is injectable so tests can drive it
  deterministically.

### 6.8 `run.js` (orchestration)

Pipeline per invocation:

1. Parse/validate CLI config (done in `index.js`, passed in).
2. Scan folder → list of MP4 paths. Print count.
3. For each file (sequentially, with spinner): probe height.
   - height ≤ 720 → mark skipped, continue.
   - height > 720 → add to queue.
4. Process queue sequentially. For each job:
   - convert with progress bar;
   - verify output;
   - if verify ok and output smaller → delete original, mark done;
   - otherwise keep original, mark failed with reasons.
5. Print summary: converted / skipped / failed counts, list failures.
6. Exit code: 0 if no failures, 1 if any job failed.

`run.js` receives all side-effectful collaborators (`spawn`, `readdir`,
`stat`, `unlink`, `ui`) as an options object, so integration-style unit tests
can inject fakes for the whole pipeline.

## 7. Data flow

```
CLI args/env ──► cli.js ──► config
                              │
folder ──► scanner.js ──► [mp4 paths]
                              │
              probe.js (ffprobe) ──► height per file
                              │
              height > 720 ──► queue.js (FIFO)
                              │
              converter.js (ffmpeg, progress) ──► <name>.mp4.265.mp4
                              │
              verifier.js (decode check + size) ──► ok?
                              │
              ok ──► unlink original ──► summary
```

## 8. Error handling

- Every external command failure produces a descriptive error including the
  command, the file, and the last lines of stderr.
- A failure on one file never aborts the run; it is recorded and reported in
  the final summary. Exit code 1 if any file failed.
- Missing/invalid `--folder`, missing binaries (spawn `ENOENT`) are detected
  up front where possible and reported clearly.
- No partial-state recovery: if a conversion fails midway, the partial output
  file is left in place (it will be overwritten by `-y` on a retry) and the
  original is kept.

## 9. SEA build

- `package.json` scripts:
  - `build:sea` — generates the SEA blob and injects it into a copy of the
    Node binary via `postject`.
  - `test` — `node --test test/`.
- `sea-config.json` points at the bundled entry. Because the app has zero
  runtime dependencies and uses only stdlib + local ESM modules, the entry is
  a small bundling step (or a single concatenated ESM file) — no third-party
  bundler required; a ~30-line build script using `node:module`/`esbuild`-free
  concatenation is acceptable, or `postject` + a generated blob from
  `node --experimental-sea-config`.
- The build script lives in `scripts/build-sea.mjs` and is documented in the
  README.

## 10. Testing strategy

- Runner: built-in `node:test` (`node --test`), assertions from
  `node:assert/strict`.
- Every module's logic is a pure function or takes injected collaborators, so
  tests never spawn real ffmpeg/ffprobe and never touch the real filesystem
  except via `node:fs` temp directories where genuinely needed (e.g. scanner
  against a fixture tree created in `os.tmpdir()`).
- Fake `spawn` helper: returns canned stdout/stderr/exit codes and records
  the argv it was called with, letting tests assert exact ffmpeg/ffprobe
  command lines.
- Each implementation iteration must end with `npm test` green before commit
  (per project rules).

## 11. Edge cases considered

- Filenames with spaces, unicode, and `#` — paths are always passed as argv
  arrays to `spawn` (never through a shell), so no quoting issues.
- Files already named `*.265.mp4` from a previous run — they end in `.mp4`
  and would be re-scanned; the scanner skips files whose name already ends
  with `.265.mp4` to make re-runs idempotent.
- Videos with no video stream or unreadable by ffprobe — recorded as failed,
  run continues.
- Very long runs — spinner/progress update at a throttled rate (≤10/s) to
  avoid flooding the terminal.
- Non-TTY output (piping to a file) — colors and spinner frames degrade to
  plain lines.