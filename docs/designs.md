# auto720p — Design

## 1. Overview

`auto720p` is a single-purpose CLI tool that scans a folder tree for MP4/MKV
videos, re-encodes any video taller than 720p down to 720p using H.265 video
and MP3 audio, and verifies the result. The original is kept by default; with
`--remove` it is deleted only when the converted file is proven intact (and,
under `--remove`, smaller). With `--mirror`, the transcode is codec-only: the
output keeps the source's exact resolution and frame rate (no scaling, no fps
cap) and only the codecs change, with inclusive threshold filtering (videos
at or above the threshold are queued).

The tool is written in plain JavaScript (ESM, no TypeScript) targeting
Node.js v26, and is packaged as a single Node SEA (Single Executable
Application) binary for deployment. Node 26's SEA supports ESM, so the source
can stay as native ESM modules bundled into one file.

## 2. Goals and non-goals

### Goals

- Recursively find `*.mp4` and `*.mkv` files under a user-specified folder.
- Detect resolution with `ffprobe`; enqueue files whose height is greater
  than 720 pixels (inclusive — at or above — under `--mirror`).
- Process the queue strictly one video at a time (sequential).
- Re-encode with `ffmpeg`: H.265 video (`libx265`), MP3 audio
  (`libmp3lame`), output next to the original with a `.265.mp4` suffix.
- Verify each output: decodable/playable and same subtitle-stream count as
  the source; with `--remove`, also smaller than the original.
- Keep the original by default; with `--remove`, delete it only after all
  checks pass.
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
- Filesystem is writable in the scanned folders (needed to write outputs;
  originals are deleted only with `--remove`).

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
| Packaging          | Node SEA via built-in `--build-sea` (esbuild bundle) | Single deployable binary |

Runtime dependencies: **zero**. This keeps the SEA bundle a single file with
no `node_modules` to embed, and keeps the build simple.

## 5. CLI interface

```
auto720p -w                                  (guided setup wizard)
auto720p --folder <path> [--ffmpeg <path>] [--ffprobe <path>] [--exclude <dir>]
         [-x <pattern>] [-s <size>] [-i] [-r] [-fhd] [-m] [-d] [-v] [-h]
```

| Parameter   | Env var           | Required | Default    | Meaning |
|-------------|-------------------|----------|------------|---------|
| `-w, --wizard`  | —              | no       | —          | Guided setup: answer a series of questions (folder, size, mode, …) to build the config; Enter accepts each default. Options already given on the command line are skipped. Recommended for new users |
| `-f, --folder`  | `AUTO720P_FOLDER`  | yes*     | —          | Root folder to scan recursively (*not required with `--wizard`) |
| `--ffmpeg`      | `AUTO720P_FFMPEG`  | no       | `ffmpeg`   | Path to ffmpeg binary |
| `--ffprobe`     | `AUTO720P_FFPROBE` | no       | `ffprobe`  | Path to ffprobe binary |
| `--exclude`     | —                 | no       | —          | Directory to skip while scanning; repeatable. Absolute or relative to the current folder |
| `-x, --exregex` | —                 | no       | —          | Skip files and folders whose name matches this glob pattern; repeatable. Only `*` (any run of characters) and `?` (one character) are wildcards; everything else is literal; the whole name must match |
| `-s, --size`    | —                 | no       | —          | Skip videos smaller than this size (not probed or queued). Suffix `G`/`M` (e.g. `2G`, `500M`) |
| `-i, --interactive` | —             | no       | —          | After scanning, pick which queued videos to process |
| `-r, --remove`  | —                 | no       | —          | Remove the original files after conversion (by default the originals are kept; the size check applies only with this flag) |
| `-fhd, --fullhd` | —                | no       | —          | Only queue videos taller than 1080p and transcode them to 1080p instead of 720p |
| `-m, --mirror`  | —                 | no       | —          | Mirror mode: re-encode at the original resolution (no downscaling, no frame-rate cap) with H.265 video and MP3 audio only; queueing becomes inclusive (≥ 720p, or ≥ 1080p with `--fullhd`) |
| `-d, --debug`   | —                 | no       | —          | Print the full ffmpeg command per attempt, plus active-switch notices, failure reasons, and free-VRAM/lookahead details |
| `-v, --version` | —                 | no       | —          | Show the version and exit |
| `-h, --help`    | —                 | no       | —          | Show help |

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
  index.js        entry point: parse args, wire modules, run pipeline
  cli.js          argument parsing + validation (pure)
  scanner.js      recursive MP4 discovery (fs injected)
  probe.js        ffprobe wrapper: full stream analysis (spawn injected)
  ffmpegArgs.js   pure command builder: analysis -> ffmpeg argv (pure)
  queue.js        FIFO job queue, sequential processing (pure)
  converter.js    ffmpeg re-encode + progress parsing (spawn injected)
  verifier.js     output integrity checks (spawn + fs injected)
  ui.js           terminal output: colors, spinner, progress bar (stream injected)
  wizard.js       guided -w setup: sequential Q&A to build the config (stream injected)
  run.js          orchestration: scan -> probe -> enqueue -> convert -> verify -> cleanup
test/
  *.test.js       one test file per module
```

### 6.1 `cli.js`

- `parseCliArgs(argv, env)` → `{ folder, ffmpeg, ffprobe }` or throws
  `CliError` with a usage message.
- Pure function: takes argv array and env object, returns config. Trivially
  unit-testable.

### 6.2 `scanner.js`

- `scanMp4Files(root, { readdir, exclude, exRegex })` → sorted array of
  absolute file paths.
- Recursive via `readdir(dir, { withFileTypes: true })`; recurses into
  directories, collects entries whose name ends with `.mp4` or `.mkv`
  (case-insensitive).
- `exclude` lists directories to skip (and everything beneath them); entries
  may be absolute or relative to the current folder.
- `exRegex` lists glob patterns (from `--exregex`); any file or directory
  whose **name** matches a pattern is skipped, and a matching directory is
  pruned with everything beneath it. Matching is done by `matchesGlob`.
- `matchesGlob(name, pattern)` — pure, dependency-free glob matcher: only
  `*` (any run of characters, including none) and `?` (exactly one character)
  are wildcards; every other character (including regex metacharacters like
  `.` `[` `{`) is literal. The whole name must match (anchored). This is
  deliberately narrower than `path.matchesGlob`, which also interprets `[...]`
  / `{...}` / `**` and does not let `*` match the empty string.
- `readdir` is injectable for tests; default is `fs.promises.readdir`.
- Symlinked directories are not followed (avoids loops); symlinked files are
  ignored.
- Results sorted by path for deterministic output and testability.

### 6.3 `probe.js`

- `analyzeVideo(file, { ffprobePath, spawn })` → `Promise<Analysis>`.
- Runs one ffprobe call per file:
  `ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,bit_rate,avg_frame_rate -show_entries format=duration,bit_rate,size -of json <file>`
- Returns a structured analysis used by the command builder:

  ```js
  {
    durationMs,            // from format.duration
    sizeBytes,             // from format.size
    video: { width, height, bitRate, frameRate },   // first video stream
    audio: [ { codec } ] // all audio streams
  }
  ```

- Rejects with a descriptive error if ffprobe fails or no video stream exists.
- `spawn` is injectable; tests supply a fake that returns canned stdout.

### 6.4 `queue.js`

- `createQueue()` → `{ add(job), process(handler), size, results }`.
- FIFO array; `process` awaits the handler for each job in order, one at a
  time, collecting `{ job, status, error }` results. A failing job does not
  abort the queue; the error is recorded and reported at the end.
- Pure logic, fully unit-testable with a fake handler.

### 6.5 `ffmpegArgs.js` — dynamic command construction

The program **never hardcodes a fixed ffmpeg command line**. Instead it
analyzes each video's attributes (via `probe.js`) and constructs the full
command from the appropriate switches and options for that file.

- `buildFfmpegArgs({ analysis, input, output, encoder, targetHeight = 720, lookahead = 48 })` →
  `string[]` (argv, no shell). Pure function, fully unit-testable.
  `targetHeight: null` selects mirror mode: no video filter at all (no scale,
  no fps cap) — the output keeps the source's exact resolution and frame rate.
- `encoder` is `'hevc_nvenc'` or `'libx265'`, chosen by the caller (see
  §6.5.2 encoder selection).

#### 6.5.1 Reference commands

These two real-world commands are the reference material the builder is
derived from. They are **not** used verbatim; the builder picks switches
based on the analyzed attributes.

Reference 1 — stream-copy audio, keep all streams:

```sh
/usr/bin/ffmpeg -i "$1" -nostdin \
  -vf "scale=w='floor(iw*720/ih/16+0.5)*16':h=720:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp" \
  -pix_fmt nv12 \
  -rc vbr \
  -c:v hevc_nvenc \
  -preset p7 \
  -cq 23 \
  -qmin 22 \
  -qmax 30 \
  -b:v 0 \
  -rc-lookahead 48 \
  -temporal-aq 1 \
  -spatial-aq 1 \
  -multipass fullres \
  -c:a copy -map 0 \
  -f mp4 "$1.265.mp4"
```

Reference 2 — AAC audio, curated stream map, faststart:

```sh
/usr/bin/ffmpeg -i "$1" -nostdin \
  -vf "scale=w='floor(iw*720/ih/16+0.5)*16':h=720:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp" \
  -pix_fmt nv12 \
  -c:v hevc_nvenc \
  -preset p7 \
  -rc vbr \
  -cq 23 \
  -qmin 22 \
  -qmax 30 \
  -b:v 0 \
  -rc-lookahead 48 \
  -temporal-aq 1 \
  -spatial-aq 1 \
  -multipass fullres \
  -c:a aac -b:a 192k \
  -map 0:v:0 -map 0:a? \
  -sn \
  -movflags +faststart \
  -f mp4 "${1%.*}.265.mp4"
```

#### 6.5.2 Builder decision rules

The builder assembles argv from these attribute-driven rules:

| Concern | Rule |
|---|---|
| Input | `-i <input>` always; `-nostdin` always. |
| Scale filter | Always `scale=w='floor(iw*<h>/ih/16+0.5)*16':h=<h>:flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp` where `<h>` is the target height (720, or 1080 under `--fullhd`). Files in the queue are known to exceed the threshold. The width expression rounds the proportional width to the nearest multiple of 16 so NVENC never receives an unaligned width (an unusual source such as 2546×1082 would otherwise scale to 2542, which NVENC HEVC rejects with EINVAL); standard resolutions are already 16-aligned, so this is a no-op for them. **Mirror mode** (`--mirror`, target height `null`): no scale filter at all — the output keeps the source's exact resolution (no 16-alignment rounding either). |
| Frame rate cap | When the source frame rate exceeds 30fps (or is unknown), append `,fps=fps=30:round=near` to cap it; sources at or below 30fps pass through unchanged (never upsampled). **Mirror mode**: no fps cap — the frame rate is untouched, only the codecs change. |
| Video bitrate | Target the source video bitrate (from the probe) so the output stays close to it. NVENC: `-b:v <source>` (`0` when unknown). libx265: ABR `-b:v <source>` when known, else CRF 23. |
| Encoder | Always `hevc_nvenc` (assume an NVIDIA GPU is available). The builder does not probe for encoder availability. |
| NVENC options | Only when encoder is `hevc_nvenc`: `-pix_fmt nv12 -rc vbr -preset p7 -cq 23 -qmin 22 -qmax 30 -b:v <source\|0> -rc-lookahead <lookahead> -temporal-aq 1 -spatial-aq 1 -multipass fullres`. `<lookahead>` defaults to 48 but is walked down a ladder to fit free VRAM — see §6.5.4. |
| libx265 options | Only when encoder is `libx265`: `-pix_fmt yuv420p -tag:v hvc1 -preset medium` plus `-b:v <source>` (ABR) when the source bitrate is known, else `-crf 23` (hvc1 tag for Apple/QuickTime playability). |
| Audio | Analysis-driven: if the source audio codec is already MP3 → `-c:a copy`; otherwise transcode to MP3 192k (`-c:a libmp3lame -b:a 192k`) per the project requirement. |
| Stream mapping | `-map 0:v:0 -map 0:a?` always. Subtitles are preserved: when the source has subtitle streams, `-map 0:s?` plus `-c:s copy` (MKV output — subs pass through verbatim, ASS styling included) or `-c:s mov_text` (MP4 output, text subs only). With no subtitles, `-sn` keeps data/attachment streams out — reference 2 style, producing a clean playable file. |
| Faststart | `-movflags +faststart` on MP4 output only (reference 2); meaningless for MKV. |
| Progress | Always `-progress pipe:1 -nostats -y` appended by the converter (not part of the pure builder). |
| Output | Container follows the source: `-f matroska <output>` (suffix `.265.mkv`) when the source is MKV — MKV holds every subtitle codec, so streams are copied verbatim and ASS styling survives — or when an MP4 source carries a bitmap (PGS/DVD/DVB) or unknown subtitle codec MP4 cannot hold. Otherwise `-f mp4 <output>` (suffix `.265.mp4`); text-only subs (subrip/ssa/ass/mov_text/webvtt/text) convert to `mov_text`. The video and audio rules are identical in both containers. |

> **Open question (flagged, not resolved):** the original requirement says
> MP3 audio, while reference 2 uses AAC 192k. The design above follows the
> stated requirement (MP3, copy when source is already MP3). If AAC is
> preferred for compatibility, only the audio rule in the table changes —
> the builder architecture is unaffected.

#### 6.5.3 Encoder selection and CPU fallback

- The constructed command **assumes an NVIDIA GPU is available** and always
  uses `hevc_nvenc`. There is no encoder-availability probe.
- If the NVENC command fails for a file — in practice because the GPU is
  missing, unusable, or the driver rejects the job — that file is retried
  **once** with the CPU encoder `libx265` before it is marked failed. This
  keeps runs going on GPU-less machines and around transient hardware/driver
  issues.
- The retry is per-file: a GPU failure on one file does not change the
  encoder assumed for the others.

#### 6.5.4 VRAM-aware lookahead adaptation

NVENC's video-memory footprint is dominated by its **surface pool** — the
frame buffers it keeps in flight. ffmpeg forces that pool to at least
`rc_lookahead + frameIntervalP + 5` surfaces whenever lookahead is enabled, so
`-rc-lookahead` is the effective memory knob (a user-set `-surfaces` cap is
overridden by the lookahead requirement). Each surface holds one NV12 frame
(`width × height × 1.5` bytes), so the pool scales with both the lookahead
depth and the output resolution.

When another process shares the GPU (e.g. an AI container), free VRAM can drop
below what the default options need, and NVENC then fails with `EINVAL` at
frame 0. To keep output quality while fitting tight VRAM, `src/vram.js`:

- Queries free VRAM **once per run** via
  `nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits` (the
  smallest value across GPUs). If `nvidia-smi` is missing or fails, VRAM is
  unknown and the default lookahead 48 is kept.
- Estimates the NVENC footprint for the file's scaled output dimensions:
  `max(16, lookahead + 9)` surfaces `× width × height × 1.5` plus a fixed
  ~250 MiB overhead (CUDA context, encoder session, multipass scratch).
- Walks a lookahead ladder `[48, 24, 12, 6, 0]` and picks the **highest**
  level whose estimate fits the free VRAM with a **1.5× safety margin**. If
  even the smallest level does not fit, it uses 0 (best effort; the §6.5.3
  libx265 fallback covers a subsequent failure).

Every quality-bearing option (preset p7, multipass fullres, cq 23, source
bitrate, resolution) is preserved — only the rate-control lookahead depth is
reduced, trading analysis foresight for memory. `--debug` prints the detected
free VRAM and the chosen lookahead per file.

### 6.6 `converter.js`

- `convertTo720p(input, output, { ffmpegPath, analysis, encoder, targetHeight,
  lookahead, spawn, onProgress, onIndeterminate, timeoutMs })`.
  `targetHeight: null` selects mirror mode (no video filter — see §6.5).
- Builds argv via `buildFfmpegArgs` (§6.5), then spawns ffmpeg with it.
- Parses `-progress pipe:1` stdout (`out_time_ms`, `progress=continue/end`)
  into a 0..1 fraction for `onProgress`, using `durationMs` from the probe
  analysis. When the duration is unknown (0) no fraction is possible, so
  `onIndeterminate` is called as media time advances instead, and the final
  `onProgress(1)` is skipped (there is no real total to complete).
- Resolves on ffmpeg exit code 0; rejects with stderr tail on failure.
- Output path = input path + `.265.mp4` (e.g. `movie.mp4` →
  `movie.mp4.265.mp4`), or `.265.mkv` when the output must use an MKV
  container (MKV source, or bitmap subtitles MP4 cannot hold — §6.5.2),
  computed by `outputPathFor(input, analysis)` (pure, tested).
- If the output file already exists, it is overwritten (`-y`) — unless it is a
  symlink. Before converting, `run.js` `lstat`s the output path and refuses the
  job (`failed`, original kept) when the path is a link, so ffmpeg can never be
  made to write through a symlink planted at the predictable `<input>.265.*`
  name to overwrite a file outside the scanned folder. `lstat` (not `stat`) is
  used so a planted link is seen as a link; a missing output (`ENOENT`) is the
  normal case and proceeds.
- The input is re-validated as a regular file immediately before ffprobe and
  ffmpeg read it: `run.js` `lstat`s the input and refuses the job when it is no
  longer a regular file. The scanner skips symlinks, but on a folder another
  party can write (shared/NAS) the file could be swapped for a symlink in the
  window between scan and use, pointing the read at a target outside the folder.
  This narrows the check/use race to the instant before spawn but cannot close
  it — a true fix needs opening with `O_NOFOLLOW` and handing ffmpeg the
  descriptor. A vanished input (`ENOENT`) is left for the probe/convert to report.

### 6.7 `verifier.js`

Three checks, all must pass:

1. **Integrity / playability** — full decode with no errors:
   `ffmpeg -v error -progress pipe:1 -nostats -i <output> -f null -`
   Any stderr output or non-zero exit means corrupted/unplayable. The
   `-progress` lines (`out_time_ms`, microseconds) on stdout drive an
   `onProgress(fraction)` callback — `out_time_ms / (durationMs × 1000)`,
   clamped and monotonic — so the caller can show a decode percentage. With
   an unknown duration no fraction is possible and `onProgress` never fires
   (the caller falls back to its indeterminate indicator).
2. **Subtitle preservation** — the output must carry exactly as many subtitle
   streams as the source had (`expectedSubtitles`, from the probe analysis;
   counted with `ffprobe -show_entries stream=codec_type`). A mismatch — or an
   unverifiable count — fails the job, so the original is only deleted when
   preservation is proven. Skipped when `expectedSubtitles` is not given.
3. **Size** — `fs.stat(output).size < fs.stat(input).size`. Only enforced
   when `requireSmaller` is true (i.e. under `--remove`, where it guards the
   deletion); the default keep mode skips it.

- `verifyOutput(input, output, { ffmpegPath, ffprobePath, spawn, stat, expectedSubtitles, onProgress, durationMs })` →
  `Promise<{ ok: boolean, reasons: string[] }>`.
- `spawn` and `stat` are injectable for tests.

### 6.8 `ui.js`

- Thin wrapper over an injectable writable stream (default `process.stdout`).
- Colors via ANSI escape codes, auto-disabled when the stream is not a TTY
  or `NO_COLOR` is set.
- Primitives:
  - `spinner` — start/stop; interval-based frame cycling
    (`⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏`); used during scanning, probing, and verification.
  - `spinnerToInfo(text)` — finalize the active spinner as a settled `i` info
    line (stop the animation, then print the line). Used so the scan line spins
    while scanning and settles into an info line once the scan completes; on a
    non-TTY the spinner never drew, so this just prints the info line.
  - `progress(label, fraction, eta)` — in-place `[####----] 42.0%` bar with an
    optional ETA suffix (TTY): the elapsed time first, then the time left, e.g.
    `5 min elapsed, 8 min left` (durations render as `N min` or `Hh Mm`). When
    piped, only a milestone-only plain line is printed.
  - `progressIndeterminate(label)` — activity indicator (label + cycling frame)
    for when the source duration is unknown and no fraction can be computed.
  - `spinnerProgress(fraction)` — appends a percentage suffix to the active
    spinner's line (`⠋ verifying movie.mkv.265.mp4  42%`); the spinner keeps
    animating. Used by the verification step; with no progress info the
    suffix is never set and the plain spinner line shows. No-op when the
    spinner is not active (non-TTY).
  - `status(label, state)` — per-file scan lines: red `failed` (✗), green
    `queued` (√), or uncolored `plain` (.) for files at/below the threshold.
  - `debug(text)` — a `d`-marked line printed only under `--debug` (switch
    notices, ffmpeg commands, failure reasons, VRAM/lookahead).
  - `blank()` — an empty line (no marker) used to separate output blocks.
- User-controlled text (filenames, and error messages that embed them) is run
  through `sanitize()` (`src/util.js`) before it is embedded in output: ANSI
  escape sequences and C0/C1 control characters are stripped, so a crafted
  filename cannot spoof the UI, move the cursor, or write to the clipboard
  (OSC 52). The UI's own escape sequences (colors, spinner, screen clear) are
  added around the sanitized data and never pass through `sanitize`.
- The timer used by the spinner is injectable so tests can drive it
  deterministically.

### 6.9 `run.js` (orchestration)

Pipeline per invocation:

1. Parse/validate CLI config (done in `index.js`, passed in).
2. With `--debug`, announce each active switch (`--fullhd`, `--mirror`,
   `--exregex`, `--remove`, `--size`, `--interactive`) as a `d` debug line
   before scanning, followed by a blank line. Each line is the parameter's
   canonical description plus its flag (e.g. `original files will be removed
   after conversion (--remove)`), from the shared `describeParam`
   (`src/params.js`) — the same text the wizard's provided-params list renders
   with an `i` prefix, so the two lists differ only by the prefix. (The
   `--debug` notice itself is omitted — it would only print when debug is
   already on.) In wizard mode the wizard already lists the provided options as
   `i` lines up front, so this switch list is skipped to avoid listing the
   parameters twice.
3. Scan folder → list of MP4/MKV paths, applying `--exclude` (directories) and
   `--exregex` (name glob patterns; a matching folder is pruned with everything
   beneath it). A blank line always precedes the scan line: in wizard mode
   `run()` adds it (the wizard's last question leaves the cursor right above),
   otherwise the app line or the debug list above already ends with one. The
   `scanning <folder> ...` line shows a spinner while scanning, then settles
   into an `i` info line; print `found N video file(s), probing ...`.
4. For each file (sequentially, with a spinner): apply the `--size` filter
   (files below the threshold are skipped before probing), then probe height.
   - Default mode (exclusive): height ≤ threshold (720, or 1080 with
     `--fullhd`) → mark skipped; height > threshold → add to queue.
   - Mirror mode (`--mirror`, inclusive): height < threshold → mark skipped;
     height ≥ threshold → add to queue (a video exactly at the threshold is
     re-encoded at its own resolution).
5. If the queue is empty, print `no qualified video files found` and exit 0 —
   before the interactive step, so it applies with or without `-i`.
6. With `-i` / `--interactive`, let the user pick which queued videos to
   process; quitting here processes nothing.
7. Measure free VRAM once (NVENC only, via `nvidia-smi`) so each file's
   lookahead can be walked down to fit the surface pool (§6.5.4).
8. Process the queue sequentially. For each job:
   - convert with a progress bar (rate-adaptive ETA, prefixed with the elapsed
     time so far — e.g. `5 min elapsed, 8 min left`); on NVENC failure, retry
     once with `libx265`;
   - verify output (clean full decode; same subtitle-stream count as the
     source; the size check applies only with `--remove`). The verifying
     spinner names the output file and appends a decode percentage as it
     advances (`⠋ verifying movie.mp4.265.mp4  42%`); with an unknown
     duration (or no progress output) the same line shows without the `%`;
   - if verify ok → mark done; delete the original with `--remove`, otherwise
     keep it. The success result line appends the total time taken
     (transcoding + verification), e.g. `(129.5KB -> 41.6KB), 3 min`. If
     verify fails, keep the original and mark failed with reasons. With
     `--debug`, the failure reason is printed prefixed by the filename.
9. Print summary: converted / skipped / failed counts, list failures.
10. Exit code: 0 if no failures, 1 if any job failed.

`run.js` receives all side-effectful collaborators (`spawn`, `readdir`,
`stat`, `unlink`, `ui`) as an options object, so integration-style unit tests
can inject fakes for the whole pipeline.

### 6.10 `wizard.js` (guided setup, `-w` / `--wizard`)

`runWizard(config, { input, output, cwd })` fills in any config option the user
did **not** already supply, by asking one question at a time — a step-by-step
guided workflow, deliberately **not** the cursor-driven selection screen of
`--interactive` (no moving between questions; just answer in order).

- **Order** (scan target → filter → transcode mode → results → diagnostics):
  folder, size, fullhd, mirror, interactive, remove, debug.
- **Each question** shows a short explanation of what the option does and the
  default in `[brackets]`; pressing Enter accepts the default. Invalid answers
  (a bad size, or anything other than y/n) re-ask the same question with an
  error instead of silently accepting.
- **Yes/no questions take a single keypress** on a terminal: `y`/`n` answer
  immediately (no Enter), Enter keeps the default. This uses raw-mode keypress
  events (`readline.emitKeypressEvents` + `setRawMode`), enabled only for the
  duration of the question so text questions keep normal line editing. On a
  non-TTY (piped input / tests) yes/no questions fall back to typing y/n +
  Enter.
- **Skipping provided options:** a question is skipped when its option is
  already set — detected from the config value itself (a boolean flag is
  "provided" when `true`; folder when non-empty; size when non-null). So
  `auto720p -w --folder /v -d` only asks about the options still missing.
- **Listing provided options:** before the questions, the options already set
  are listed as `i` info lines (cyan `i` on a TTY, matching `ui.info`; values
  sanitized) so the user sees what will be skipped. This is shown **always**,
  not just with `--debug`, with a blank line before and after the list. Each
  line is the parameter's canonical description plus its flag (e.g. `original
  files will be removed after conversion (--remove)`), from the shared
  `describeParam` (`src/params.js`) — the same text the `--debug` switch list
  renders with a `d` prefix, so the two lists differ only by the prefix.
- **Input handling:** lines are buffered as they arrive and consumed one per
  question, so batched/piped stdin is never dropped; if stdin closes early the
  remaining questions fall back to their defaults (no hang).
- `input`/`output`/`cwd` are injectable for tests. The config object is mutated
  in place and returned. `index.js` runs the wizard after arg parsing and
  before `validateFolder`, so the answered folder is validated like any other.

## 7. Data flow

```
CLI args/env ──► cli.js ──► config
                               │
          (-w: wizard.js fills in any option not yet provided)
                               │
folder ──► scanner.js ──► [mp4/mkv paths]
                              │
              probe.js (ffprobe) ──► Analysis (streams, duration)
                              │
              height > 720 (≥ 720 with --mirror) ──► queue.js (FIFO)
                              │
              ffmpegArgs.js (analysis ──► argv) ──► converter.js (ffmpeg)
                              │                        └──► <name>.mp4.265.mp4
              verifier.js (decode + subtitle count + size) ──► ok?
                              │
              ok ──► keep original (unlink with --remove) ──► summary
```

## 8. Error handling

- Every external command failure produces a descriptive error including the
  command, the file, and the last lines of stderr.
- Every spawned child process has a timeout so a hung command cannot block the
  queue: ffprobe 60 s, transcode 3x the source's play time, decode verification
  1x play time, and the nvidia-smi VRAM query 10 s. A timeout kills the child,
  fails that file, and keeps the original. Budgets are clamped to Node's
  `setTimeout` maximum (2^31-1 ms) so a very long video cannot overflow it.
- The transcode also has a no-progress stall watchdog (5 min): a corrupt input
  can make ffmpeg spin in a decode-error loop that never emits a progress line,
  which would otherwise burn the whole 3x play-time budget. If no progress line
  arrives within the window the child is killed and the file fails. The job line
  (filename + activity frame) is drawn the moment the child spawns, so the line
  is never blank even while waiting for the first progress line.
- A failure on one file never aborts the run; it is recorded and reported in
  the final summary. Exit code 1 if any file failed.
- Missing/invalid `--folder`, missing binaries (spawn `ENOENT`) are detected
  up front where possible and reported clearly.
- No partial-state recovery: if a conversion fails midway, the partial output
  file is left in place (it will be overwritten by `-y` on a retry) and the
  original is kept.

## 9. SEA build

Node.js v25.5+ (and therefore v26) ships a built-in `--build-sea` flag that
generates the preparation blob **and** injects it into a copy of the Node
binary in one step — no external `postject` tool required. This is the
approach used here; it also avoids the postject segfault seen on stripped
PIE Node binaries.

- `package.json` scripts:
  - `build:sea` — runs `scripts/build-sea.mjs`.
  - `test` — `node --test test/`.
- Build steps (`scripts/build-sea.mjs`):
  1. Bundle all ESM sources into a single CommonJS file with `esbuild`
     (a devDependency; `node:` builtins stay external). SEA embeds one script,
     and the app has zero runtime dependencies.
  2. Write a `sea-config.json` with `main` (the bundle), `mainFormat:
     "commonjs"`, `output` (the target executable), and
     `disableExperimentalSEAWarning: true`.
  3. Run `node --build-sea sea-config.json`, which produces the single
     executable at `dist/auto720p`.
- The build script is documented in the README.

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
- Files already named `*.265.mp4` / `*.265.mkv` from a previous run — they end
  in a scanned extension and would be re-scanned; the scanner skips files
  whose name already ends with `.265.mp4` or `.265.mkv` to make re-runs
  idempotent.
- Videos with no video stream or unreadable by ffprobe — recorded as failed,
  run continues.
- Very long runs — spinner/progress update at a throttled rate (≤10/s) to
  avoid flooding the terminal.
- Non-TTY output (piping to a file) — colors and spinner frames degrade to
  plain lines.
- Videos with subtitle streams — preserved: text subs convert to MP4-native
  `mov_text`; bitmap subs (PGS/DVD/DVB) or unknown codecs force an MKV output
  (`.265.mkv`) with every subtitle stream copied verbatim. Data/attachment
  streams are still dropped by the selective `-map`.
- NVENC unavailable or failing — the command always assumes a GPU; a
  one-time `libx265` retry per file covers missing/broken GPU (§6.5.3).
- Source audio already MP3 — copied instead of re-encoded (no quality loss,
  faster); decided per-file from the probe analysis.