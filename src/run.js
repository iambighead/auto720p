import fs from 'node:fs/promises';
import path from 'node:path';
import { scanMp4Files } from './scanner.js';
import { analyzeVideo } from './probe.js';
import { createQueue } from './queue.js';
import { convertTo720p, outputPathFor } from './converter.js';
import { verifyOutput } from './verifier.js';
import { createEtaTracker, formatEta, formatDuration } from './eta.js';
import { selectFromQueue } from './interactive.js';
import { formatBytes, formatSizeDetail } from './format.js';
import { registerSignalCleanup } from './signals.js';
import { queryFreeVramMib, chooseLookahead } from './vram.js';

/**
 * Result-line label: the filename, prefixed with its immediate parent folder
 * when the file sits in a subdirectory of the scan root — only one level up,
 * e.g. "xyz/file.mp4" for "<root>/abc/xyz/file.mp4". Files directly in the
 * root show just the filename.
 */
function resultLabelFor(file, root) {
  const base = path.basename(file);
  const dir = path.dirname(file);
  return dir === root ? base : `${path.basename(dir)}/${base}`;
}

/**
 * Full pipeline: scan -> probe -> enqueue -> convert -> verify -> cleanup.
 * All side-effectful collaborators are injectable for tests.
 * Returns { converted, skipped, failed, failures }.
 */
export async function run(config, deps = {}) {
  const {
    readdir,
    spawn,
    stat = fs.stat,
    lstat = fs.lstat,
    unlink = fs.unlink,
    ui,
    // Wall-clock source for the elapsed/total time readouts; injectable so
    // tests can drive them deterministically.
    now = () => Date.now(),
  } = deps;

  const { folder, ffmpeg, ffprobe } = config;
  // Resolved scan root, used to decide whether a result label needs its parent
  // folder (files in subdirectories of the root show "parent/file.mp4").
  const root = path.resolve(folder);
  // Assume an NVIDIA GPU is available: build with hevc_nvenc by default.
  // If that command fails (e.g. no GPU), fall back to CPU (libx265) per file.
  const encoder = deps.encoder ?? 'hevc_nvenc';
  const selectFn = deps.selectFromQueue ?? selectFromQueue;
  // Queue videos taller than this and transcode down to it: 720p by default,
  // 1080p with --fullhd.
  const heightThreshold = config.fullHd ? 1080 : 720;
  // With --debug, report the full ffmpeg command for each conversion attempt.
  const reportCommand = (cmd) => { if (config.debug) ui.debug(cmd); };

  // Re-validate the input is still a regular file right before ffprobe/ffmpeg
  // read it. The scanner skips symlinks, but on a folder another party can
  // write (shared/NAS) the file could be swapped for a symlink in the window
  // between scan and use, pointing the read at a target outside the folder.
  // lstat (not stat) so a planted link is seen as a link; ENOENT (the file
  // vanished) is left for the probe/convert to report. shortcut: this narrows
  // the check/use race to the instant before spawn but cannot close it — a
  // true fix needs opening with O_NOFOLLOW and handing ffmpeg the descriptor.
  async function assertRegularFile(file) {
    let stats = null;
    try {
      stats = await lstat(file);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (stats && !stats.isFile()) {
      throw new Error(`refusing to convert: input is not a regular file (${file})`);
    }
  }

  // Track the conversion in flight so an interrupting signal (Ctrl+C / TERM)
  // can remove the half-written output before we exit. Once encoding finishes
  // and verification starts, the output is complete: an interrupt then keeps
  // the file and asks for a manual check instead of deleting it.
  let currentOutput = null;
  let currentChild = null;
  let outputComplete = false;
  const unregisterSignals = registerSignalCleanup({
    getPartialOutput: () => currentOutput,
    stopChild: () => {
      try { currentChild?.kill('SIGKILL'); } catch { /* already exited */ }
    },
    outputComplete: () => outputComplete,
  });

  try {
    // The app line is printed once by index.js at the very start; run() does
    // not print it (so it is not repeated when running after the wizard).
    // With --debug, announce every active switch up front, before scanning.
    // (The --debug notice itself is omitted: it would only print when debug is
    // already on, telling you debug is on.) In wizard mode the wizard already
    // lists the provided options as "i" lines up front, so the switch list is
    // skipped to avoid listing the parameters twice.
    if (config.debug && !config.wizard) {
      let listed = false;
      if (config.fullHd) {
        ui.debug(`selecting > ${heightThreshold}p video and transcode to ${heightThreshold}p (--fullhd)`);
        listed = true;
      }
      if (config.mirror) {
        ui.debug(`mirror mode: re-encoding at the original resolution (H.265 + MP3 only, no downscaling), selecting videos at or above ${heightThreshold}p (--mirror)`);
        listed = true;
      }
      if (config.exRegex?.length) {
        ui.debug(`excluding names matching: ${config.exRegex.join(', ')} (--exregex)`);
        listed = true;
      }
      if (config.remove) {
        ui.debug('original files will be removed after conversion (--remove)');
        listed = true;
      }
      if (config.minSize) {
        ui.debug(`files below ${formatBytes(config.minSize)} are ignored (--size)`);
        listed = true;
      }
      if (config.interactive) {
        ui.debug('interactive mode: choose which videos to process after scanning (--interactive)');
        listed = true;
      }
      // A blank line after the list so it is not cramped against the scan line.
      if (listed) ui.blank();
    }
    // The wizard's last question leaves the cursor right above the scan line,
    // so add a blank line to separate them. Outside the wizard the app line
    // (ui.title) or the debug list above already ends with a blank line.
    if (config.wizard) ui.blank();
    // Spin while scanning, then settle the line into a normal "i" info line.
    const scanText = `scanning ${folder} for video files...`;
    ui.startSpinner(scanText);
    const files = await scanMp4Files(folder, {
      readdir,
      exclude: config.exclude ?? [],
      exRegex: config.exRegex ?? [],
    });
    ui.spinnerToInfo(scanText);
    ui.info(`found ${files.length} video file(s), probing ...`);

    const queuedJobs = [];
    let skipped = 0;
    // Files that exist but could not be probed (corrupt, unsupported, ffprobe
    // error). Collected so they show up in the summary and exit code instead of
    // vanishing; the per-file "✗" status line is printed as each one fails.
    const probeFailures = [];

    // Phase 1: probe every file, collect those above the height threshold.
    for (const file of files) {
      const name = path.basename(file);

      // --size filter: skip files below the threshold before probing, so they
      // are never checked and never queued (applies to interactive and not).
      if (config.minSize) {
        let fileSize = null;
        try {
          ({ size: fileSize } = await stat(file));
        } catch { /* unreadable: do not filter, let the probe report it */ }
        if (fileSize !== null && fileSize < config.minSize) {
          skipped += 1;
          continue;
        }
      }

      ui.startSpinner(`probing ${name}`);
      let analysis;
      try {
        await assertRegularFile(file);
        analysis = await analyzeVideo(file, { ffprobePath: ffprobe, spawn });
      } catch (err) {
        ui.stopSpinner();
        ui.status(name, 'failed', err.message);
        probeFailures.push({ file, error: err.message });
        continue;
      }
      ui.stopSpinner();

      const size = formatBytes(analysis.sizeBytes);
      const detail = size ? `${analysis.video.height}p / ${size}` : `${analysis.video.height}p`;

      // Mirror mode queues videos AT OR ABOVE the threshold (they are
      // re-encoded at their own resolution); the default mode queues videos
      // strictly ABOVE it (they get downscaled to the threshold).
      const heightQualifies = config.mirror
        ? analysis.video.height >= heightThreshold
        : analysis.video.height > heightThreshold;
      if (!heightQualifies) {
        skipped += 1;
        ui.status(name, 'plain', detail);
        continue;
      }

      ui.status(name, 'queued', detail);
      queuedJobs.push({ file, analysis });
    }

    // Nothing above the height threshold (or everything filtered out): report and
    // exit before the interactive step, so it applies with or without -i.
    if (queuedJobs.length === 0) {
      // Files were found but none could be probed: report them as failures
      // instead of claiming there was nothing to do.
      if (probeFailures.length > 0) {
        ui.summary({ converted: 0, skipped, failed: probeFailures.length });
        return { converted: 0, skipped, failed: probeFailures.length, failures: probeFailures };
      }
      ui.info('no qualified video files found');
      return { converted: 0, skipped, failed: 0, failures: [] };
    }

    // Optional interactive selection: the user toggles which videos to process.
    let jobsToProcess = queuedJobs;
    if (config.interactive) {
      const selected = await selectFn(queuedJobs, deps);
      if (selected === null) {
        ui.summary({ converted: 0, skipped, failed: 0 });
        return { converted: 0, skipped, failed: 0, failures: [] };
      }
      jobsToProcess = selected;
    }

    // Phase 2: process the selected jobs one at a time.
    // VRAM-aware NVENC tuning: measure free VRAM once (hardware encoder only)
    // so each file's lookahead can be walked down to fit the surface pool.
    let freeVramMib = null;
    if (encoder === 'hevc_nvenc') {
      freeVramMib = await queryFreeVramMib({ spawn });
      if (config.debug) {
        ui.debug(freeVramMib != null
          ? `free VRAM: ${freeVramMib} MiB`
          : 'free VRAM: unknown (nvidia-smi unavailable), using default lookahead');
      }
    }
    const queue = createQueue();
    for (const job of jobsToProcess) queue.add(job);
    const totalJobs = queue.size;
    let jobNum = 0;
    await queue.process(async ({ file, analysis }) => {
      jobNum += 1;
      const name = path.basename(file);
      const output = outputPathFor(file, analysis);
      const progressLabel = `${jobNum} / ${totalJobs} - ${name}`;
      // Wall-clock start of this job, for the elapsed (during conversion) and
      // total (transcode + verification) time readouts.
      const jobStart = now();

      // Track the processing rate and show a time-left estimate once past 2%.
      const etaTracker = createEtaTracker({ now });
      const reportProgress = (f) => {
        const etaMs = etaTracker.update(f);
        const elapsedMs = now() - jobStart;
        ui.progress(progressLabel, f, f < 1 ? formatEta(etaMs, elapsedMs) : '');
      };
      // When the source duration is unknown there is no fraction (and no ETA);
      // show an activity indicator instead so the line is not frozen.
      const reportIndeterminate = () => {
        ui.progressIndeterminate(progressLabel);
      };

      // Mark this output as "in flight" so a signal can clean it up; clear it
      // once the job is done (the output is then complete, not partial).
      currentOutput = output;
      currentChild = null;
      outputComplete = false;
      // Mirror mode re-encodes at the source resolution: a null target height
      // tells the builder to omit the video filter entirely (no scaling, no
      // fps cap — only the codecs change).
      const targetHeight = config.mirror ? null : heightThreshold;
      // Hardware encoder: pick the highest lookahead that fits free VRAM.
      // The libx265 retry below does not use lookahead, so this is NVENC-only.
      const lookahead = encoder === 'hevc_nvenc'
        ? chooseLookahead({ analysis, targetHeight, freeVramMib })
        : undefined;
      if (config.debug && encoder === 'hevc_nvenc') {
        ui.debug(`${name}: rc-lookahead ${lookahead}`);
      }
      try {
        // Re-validate the input is still a regular file: it could have been
        // swapped for a symlink since the scan (see assertRegularFile above).
        await assertRegularFile(file);
        // Refuse to write through a symlink planted at the output path: ffmpeg
        // runs with -y and would follow the link, overwriting its target —
        // possibly a file outside the scanned folder. lstat (not stat) so a
        // planted link is seen as a link; ENOENT means no output exists yet,
        // which is the normal case and is fine.
        let outStats = null;
        try {
          outStats = await lstat(output);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
        if (outStats?.isSymbolicLink()) {
          throw new Error(`refusing to convert: output path is a symlink (${output})`);
        }
        // Convert with a progress bar (no spinner, to avoid line contention).
        // If the hardware encoder fails, retry once with the software encoder.
        // onStarted draws the job line (filename + activity frame) the moment the
        // child spawns, so the line is never blank even if ffmpeg emits no
        // progress (e.g. a corrupt input that spins in a decode-error loop).
        try {
          await convertTo720p(file, output, {
            ffmpegPath: ffmpeg,
            analysis,
            encoder,
            targetHeight,
            lookahead,
            spawn,
            onStarted: () => ui.progressIndeterminate(progressLabel),
            onProgress: reportProgress,
            onIndeterminate: reportIndeterminate,
            onChild: (child) => { currentChild = child; },
            onCommand: reportCommand,
          });
        } catch (err) {
          if (encoder !== 'hevc_nvenc') throw err;
          ui.progressDone();
          ui.info(`${name}: NVENC failed, retrying with libx265`);
          // With --debug, surface the encoder's error so the failure is diagnosable.
          if (config.debug) ui.debug(`${name}: NVENC failed: ${err.message}`);
          etaTracker.reset();
          await convertTo720p(file, output, {
            ffmpegPath: ffmpeg,
            analysis,
            encoder: 'libx265',
            targetHeight,
            spawn,
            onStarted: () => ui.progressIndeterminate(progressLabel),
            onProgress: reportProgress,
            onIndeterminate: reportIndeterminate,
            onChild: (child) => { currentChild = child; },
            onCommand: reportCommand,
          });
        }
        ui.progressDone();

        // Encoding is done; from here the output file is complete. An interrupt
        // during verification preserves it for a manual check instead of deleting.
        outputComplete = true;

        // The verification line names the new file (the output), not the
        // source: that is the file being checked. The spinner keeps spinning
        // throughout; decode progress appends a "  42%" suffix to the same
        // line, and with no progress info (unknown duration) the plain
        // spinner line shows.
        const verifyName = path.basename(output);
        ui.startSpinner(`verifying ${verifyName}`);
        let verdict;
        try {
          verdict = await verifyOutput(file, output, {
            ffmpegPath: ffmpeg,
            ffprobePath: ffprobe,
            spawn,
            stat,
            // Track the decode child so an interrupting signal kills it instead
            // of leaving it orphaned (currentChild still points at the finished
            // conversion child until this replaces it).
            onChild: (child) => { currentChild = child; },
            // Decode percentage appended to the spinner line (see above).
            onProgress: (fraction) => ui.spinnerProgress(fraction),
            // Only --remove deletes the original, so the size check guards
            // the deletion; by default the original is kept and it is moot.
            requireSmaller: Boolean(config.remove),
            // Bound the decode check by the source's play time (1x), per spec.
            durationMs: analysis.durationMs,
            // The output must carry exactly the source's subtitle streams; a
            // lost stream fails the job so the original is kept.
            expectedSubtitles: analysis.subtitles.length,
          });
        } finally {
          ui.stopSpinner();
        }

        if (!verdict.ok) {
          throw new Error(`verification failed: ${verdict.reasons.join('; ')}`);
        }

        if (config.remove) await unlink(file);

        // Success: keep the line, showing original -> new size and the total
        // time taken (transcoding + verification).
        let newSize = null;
        try { newSize = (await stat(output)).size; } catch { /* output gone */ }
        const totalMs = now() - jobStart;
        const sizeDetail = formatSizeDetail(analysis.sizeBytes, newSize, ui.color);
        const timeDetail = formatDuration(totalMs);
        const detail = [sizeDetail, timeDetail].filter(Boolean).join(', ');
        ui.result(jobNum, totalJobs, true, resultLabelFor(file, root), detail);
        return { output };
      } catch (err) {
        // Failure: keep the line, showing the original size only. With --debug,
        // report the reason (prefixed with the filename) for context.
        if (config.debug) ui.debug(`${name}: ${err.message}`);
        ui.result(jobNum, totalJobs, false, resultLabelFor(file, root), formatSizeDetail(analysis.sizeBytes, null, ui.color));
        throw err;
      } finally {
        currentOutput = null;
        currentChild = null;
        outputComplete = false;
      }
    });

    // Phase 3: summary. Result lines were already printed as each job finished.
    // failures starts from the probe failures and gains the conversion failures,
    // so the count and the list cover every file that did not succeed.
    let converted = 0;
    const failures = [...probeFailures];
    for (const result of queue.results) {
      if (result.status === 'done') {
        converted += 1;
      } else {
        failures.push({ file: result.job.file, error: result.error.message });
      }
    }

    ui.summary({ converted, skipped, failed: failures.length });
    return { converted, skipped, failed: failures.length, failures };
  } finally {
    unregisterSignals();
  }
}