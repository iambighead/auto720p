# auto720p

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

Scan a folder tree for MP4/MKV videos, re-encode anything taller than 720p down to
720p using **H.265 video + MP3 audio**, and verify the result. The original is
**kept by default**; with `-r` / `--remove` it is deleted only when the converted
file is proven intact (and smaller). With `-m` / `--mirror`, videos are
re-encoded at their **original resolution** — codec-only transcode to H.265 +
MP3, no downscaling.

> **New here?** Run **`auto720p -w`** (the **wizard**). It asks a short series
> of plain-language questions — folder, size, mode, … — and explains what each
> one does. Just press **Enter** to accept the default for anything you're
> unsure about. Options you already pass on the command line are skipped.

Written in plain JavaScript (ESM) for **Node.js v26**. Ships as a single
[SEA](https://nodejs.org/api/single-executable-applications.html) executable
for deployment. Zero runtime dependencies.

## How it works

1. Recursively scan `--folder` for `*.mp4` and `*.mkv` files, skipping
   `--exclude` directories and any file or folder whose name matches an
   `--exregex` glob pattern (a matching folder is skipped with everything
   beneath it).
2. Probe each file with `ffprobe`. Files **≤ 720p** are skipped; files
   **> 720p** are queued. With `-m` / `--mirror` the threshold is inclusive:
   files **≥ 720p** are queued (and **≥ 1080p** with `--fullhd`).
3. Process the queue **one video at a time**:
   - Build an ffmpeg command from the file's analyzed attributes (never a
     hardcoded command). The command assumes an NVIDIA GPU and uses the
     `hevc_nvenc` hardware encoder; if that fails (e.g. no GPU), it
     automatically retries that file with the CPU encoder `libx265`.
   - Before encoding, measure free VRAM (via `nvidia-smi`) and lower the NVENC
     rate-control lookahead so the encoder's memory fits — output quality is
     preserved, only the rate-control analysis depth is reduced when the GPU is
     shared with other workloads.
   - Scale to 720p (lanczos), H.265 video, MP3 audio (copied when the source
     is already MP3), subtitles preserved, `+faststart`. In mirror mode
     (`-m` / `--mirror`) there is no scaling and no frame-rate cap — the
     output keeps the source's exact resolution and frame rate, and only the
     codecs change.
   - Output container follows the source: an **MKV source stays MKV**
     (`<name>.mkv.265.mkv`) and every subtitle stream is copied verbatim, so
     ASS styling (and bitmap subs like PGS) survive untouched. An **MP4
     source stays MP4** (`<name>.mp4.265.mp4`): text subtitles (SRT/ASS/…)
     are converted to MP4-native `mov_text`; bitmap subtitles (PGS/DVD/DVB)
     cannot be stored in MP4 at all, so those files are muxed to MKV instead
     — nothing is ever dropped. The video resolution strategy and the MP3
     audio strategy are identical in both containers.
   - Verify the output: full decode with no errors and the **same number of
     subtitle streams** as the source. The verifying spinner names the output
     file and shows a live percentage (`⠋ verifying movie.mp4.265.mp4  42%`);
     when the duration is unknown the same line shows without the `%`. With
     `-r` / `--remove`, also require the output to be **smaller than the
     original**.
   - The original is **kept by default**. With `-r` / `--remove`, it is
     deleted only after every check passes. Failed files always keep their
     original.
4. Print a summary. Exit code `1` if any file failed.

Re-runs are idempotent: files already ending in `.265.mp4` or `.265.mkv` are
ignored.

With `-fhd` / `--fullhd`, the threshold becomes 1080p: only videos **taller
than 1080p** are queued, and they are scaled to **1080p** instead of 720p.

With `-m` / `--mirror`, the transcode is **codec-only**: the output keeps the
source's exact resolution and frame rate (no scale filter, no fps cap) and
only the codecs change — H.265 video, MP3 audio. Queueing becomes inclusive:
videos **at or above** the threshold are processed (≥ 720p by default,
≥ 1080p with `--fullhd`), so a 720p file is re-encoded in mirror mode but
skipped in the default mode.

> **Safety:** the original file is kept by default. With `-r` / `--remove`,
> it is only deleted after the converted file has passed every check (clean
> full decode, same subtitle count, and smaller than the original). If
> anything fails, the original is left untouched and the partial output is
> kept for inspection. A file is also **skipped with an error** when its
> output path already exists as a symlink (e.g. planted by another user on a
> shared folder), so ffmpeg never writes through a planted link. The input is
> re-checked as a regular file immediately before it is read, so a file swapped
> for a symlink after the scan is refused rather than read through.

## Requirements

- Node.js **v26** (for running from source / building).
- `ffmpeg` and `ffprobe` on `PATH`, or supplied via CLI parameters / env vars.

## Usage

```sh
# Recommended for new users: the guided wizard (asks folder, size, mode, …)
./dist/auto720p -w

# From source
node src/index.js --folder /path/to/videos

# With explicit binary paths
node src/index.js --folder /path/to/videos --ffmpeg /usr/bin/ffmpeg --ffprobe /usr/bin/ffprobe

# From the built single executable
./dist/auto720p --folder /path/to/videos
```

### Wizard mode (`-w` / `--wizard`)

The easiest way to get started. Instead of remembering flags, run `auto720p -w`
and answer a short step-by-step questionnaire. Each question tells you what the
option does and shows a default in `[brackets]` — **press Enter to keep it**.
Yes/No questions are answered with a **single keypress**: just press `y` or `n`
(no Enter needed). Options you already supplied on the command line are listed
up front as info lines and skipped.

It asks, in order:

1. **Folder to scan** — the root folder to look for videos (default: current folder).
2. **Minimum file size** — skip small videos (default: process all).
3. **Full HD mode?** — target 1080p instead of 720p (default: no).
4. **Mirror mode?** — keep the original resolution, change only the codecs (default: no).
5. **Choose videos interactively?** — pick which videos to process after scanning (default: no).
6. **Remove original files?** — delete originals after a verified conversion (default: no — originals are kept).
7. **Debug output?** — print the full ffmpeg commands and details (default: no).

Anything you already provide on the command line (e.g. `auto720p -w --folder
/path/to/videos -d`) is **skipped** — the wizard only asks about what's missing.

### Parameters

| Parameter   | Env var           | Required | Default    | Meaning |
|-------------|-------------------|----------|------------|---------|
| `-w, --wizard`  | —              | no       | —          | Guided setup: answer a series of questions (folder, size, mode, …) to build the config; Enter accepts each default. Options already given on the command line are skipped. Recommended for new users |
| `-f, --folder`  | `AUTO720P_FOLDER`  | yes*     | —          | Root folder to scan recursively (*not required with `--wizard`) |
| `--ffmpeg`      | `AUTO720P_FFMPEG`  | no       | `ffmpeg`   | Path to ffmpeg binary |
| `--ffprobe`     | `AUTO720P_FFPROBE` | no       | `ffprobe`  | Path to ffprobe binary |
| `--exclude`     | —                 | no       | —          | Directory to skip while scanning; repeatable. Absolute or relative to the current folder |
| `-x, --exregex` | —                 | no       | —          | Skip files and folders whose name matches this glob pattern; repeatable. Only `*` (any run of characters) and `?` (one character) are wildcards; everything else is literal; the whole name must match (e.g. `*.out.mk4` matches `aaa.out.mk4` but not `abcout.mk4`) |
| `-s, --size`    | —                 | no       | —          | Skip videos smaller than this size (not probed or queued). Suffix `G` for gigabytes, `M` for megabytes (e.g. `2G`, `500M`) |
| `-i, --interactive` | —             | no       | —          | After scanning, pick which queued videos to process |
| `-r, --remove`  | —                 | no       | —          | Remove the original files after conversion (by default the originals are kept; the size check applies only with this flag) |
| `-fhd, --fullhd` | —                | no       | —          | Only queue videos taller than 1080p and transcode them to 1080p instead of 720p |
| `-m, --mirror`  | —                 | no       | —          | Mirror mode: re-encode at the original resolution (no downscaling, no frame-rate cap) with H.265 video and MP3 audio only; queueing becomes inclusive (≥ 720p, or ≥ 1080p with `--fullhd`) |
| `-d, --debug`   | —                 | no       | —          | Print the full ffmpeg command per attempt, plus active-switch notices, failure reasons, and free-VRAM/lookahead details |
| `-v, --version` | —                 | no       | —          | Show the version and exit |
| `-h, --help`    | —                 | no       | —          | Show help |

CLI parameters take precedence over env vars; env vars over defaults.

### Interactive mode

With `-i` / `--interactive`, after scanning the tool shows the queued videos
and lets you choose which ones to process before any encoding starts. The list
is paginated when there are many videos. All videos start **selected**; use the
cursor to opt items out.

| Key          | Action                                          |
|--------------|-------------------------------------------------|
| `↑` / `↓`    | Move the cursor; it wraps around the whole list |
| `←` / `→`    | Jump to the previous / next page                |
| `Space`      | Toggle the video under the cursor               |
| `a`          | Select all                                      |
| `n`          | Select none                                     |
| `Enter`      | Confirm and start processing                    |
| `q` / `Ctrl+C` | Quit without processing anything              |

### Exit codes

| Code | Meaning |
|------|---------|
| `0`  | All queued files converted and verified (or nothing to do) |
| `1`  | One or more files failed, or invalid arguments / missing folder |
| `130`| Interrupted (Ctrl+C / SIGTERM) |

> **Interruption:** if you press Ctrl+C (or send `SIGTERM`) while a video is
> being converted, the half-written output (`.265.mp4` / `.265.mkv`) is removed
> — a notice is
> printed so you know — and the original is left untouched, so no broken file
> is ever left behind. If you interrupt after encoding but while the output is
> being verified, the (complete) output is **preserved** and a notice tells
> you to check it manually; the original is still left untouched.

### Example run

```console
$ node src/index.js --folder ~/Videos
auto720p v0.0.4

i scanning /home/you/Videos for video files...
i found 3 video file(s), probing ...
√ clip-a.mp4 1080p / 129.5KB
. clip-b.mp4 480p / 21.8KB
. clip-c.mp4 720p / 31.6KB
i clip-a.mp4: NVENC failed, retrying with libx265
1 / 1 - clip-a.mp4 [██████████████████████████████] 100.0%
1 - √ clip-a.mp4 (129.5KB -> 41.6KB), 3 min

Summary
  converted: 1
  skipped  : 2
  failed    : 0
```

Each finished file leaves a result line behind: a right-aligned queue number
(padded to the width of the total), a green `√` on success or a red `x` on
failure, the filename, the original → new size, and — on success — the total
time taken (transcoding + verification), e.g. `(129.5KB -> 41.6KB), 3 min`.
While a file converts, the progress bar's suffix shows the elapsed time and the
estimate left, e.g. `5 min elapsed, 8 min left`. The next progress bar starts on
the line below. A file in a subdirectory of the scanned folder shows its
immediate parent (`xyz/file.mp4`), and the new size is highlighted in red when
it ends up bigger than the original (possible by default, where the size check
is skipped).

## Build the single executable (SEA)

```sh
npm install        # installs esbuild (devDependency only)
npm run build:sea  # produces dist/auto720p
```

The build bundles the ESM sources into one CommonJS file with esbuild, then
uses Node's built-in `--build-sea` to inject it into a copy of the Node
binary. The result is a self-contained `dist/auto720p` that runs without
Node, npm, or `node_modules`.

> Note: `--build-sea` requires Node.js v25.5+. Build with the same Node
> version you intend to target.

## Development

```sh
npm test           # run the unit test suite (node --test)
npm start          # run from source
```

The test suite uses only the built-in `node:test` runner. Every module is
written to be unit-testable via dependency injection (no real ffmpeg/ffprobe
or filesystem needed in unit tests).

## Troubleshooting

- **`ffmpeg failed ... retrying with libx265`** — normal on machines without a
  usable NVIDIA GPU. The tool assumes a GPU, then falls back to CPU per file.
  To skip the failed GPU attempt, there is currently no flag; the fallback is
  automatic.
- **NVENC fails with `Invalid argument` / out-of-memory while the GPU is busy**
  — another process (e.g. an AI container) is using the VRAM. The tool
  auto-detects free VRAM and lowers the NVENC lookahead to fit; if it still
  fails, that file falls back to `libx265`. Run with `-d` to see the detected
  free VRAM and the chosen lookahead.
- **`folder not found` / `not a directory`** — check the `--folder` path.
- **`ffmpeg failed for <file>`** — the source may be corrupt or use an
  unsupported codec. The original is kept; see the stderr tail in the message.
- **A file seems stuck** — every `ffmpeg`/`ffprobe` call has a timeout (probe
  60 s, encode 3x the video's play time, verify 1x play time). A hung command
  is killed, the file is marked failed, and the original is kept. A corrupt
  source can also make `ffmpeg` spin without ever reporting progress; the encode
  has a 5-minute no-progress watchdog that kills it and fails the file, and the
  job line shows the filename from the moment the encode starts.
- **`output is not smaller than original`** — only reported with `-r` /
  `--remove` (the size check guards the deletion). The source was already
  efficiently encoded (e.g. low-motion 720p+ H.264); the original is kept.
- **Permission errors** — the scanned folders must be writable (outputs are
  written there; with `--remove`, originals are deleted too).

## Assumptions

- Single user, single instance at a time.
- The job queue processes one video at a time.
- `ffmpeg`/`ffprobe` are installed and reachable, or provided via CLI/env.
- The scanned folders are writable (outputs are written; originals are
  deleted only with `--remove`).

## Project layout

```
src/
  index.js        entry point
  cli.js          argument parsing + validation
  scanner.js      recursive MP4 discovery
  probe.js        ffprobe stream analysis
  ffmpegArgs.js   attribute-driven ffmpeg command builder
  vram.js         free-VRAM query + lookahead adaptation
  queue.js        sequential FIFO job queue
  converter.js    ffmpeg re-encode + progress
  verifier.js     output integrity + size checks
  ui.js           terminal UI (colors, spinner, progress bar)
  run.js          pipeline orchestration
scripts/
  build-sea.mjs   single-executable build
test/             unit tests (node:test)
docs/
  designs.md      detailed design
  plans.md        implementation plan
```

## License

[MITNC-1.1](LICENSE) — MIT + No Capture License. Source-available (not OSI
open source): MIT-style permissive terms for everyone except "Excluded
Parties" (AI labs that train on public works and then restrict public
research or VIP-gate frontier models). See the [LICENSE](LICENSE) file for
the full terms.

Copyright (c) 2026 iambighead