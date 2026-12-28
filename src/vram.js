import { spawn } from 'node:child_process';

/**
 * VRAM-aware NVENC tuning.
 *
 * NVENC's video-memory footprint is dominated by its surface pool (the frame
 * buffers it keeps in flight). ffmpeg forces that pool to at least
 * `rc_lookahead + frameIntervalP + 5` surfaces whenever lookahead is enabled,
 * so `-rc-lookahead` is the effective memory knob — a user-set `-surfaces`
 * cap is overridden by the lookahead requirement. Each surface holds one
 * NV12 frame (width * height * 1.5 bytes), so the pool scales with both the
 * lookahead depth and the output resolution.
 *
 * To keep output quality while fitting tight VRAM (e.g. when another process
 * shares the GPU), we keep every quality-bearing option (preset, multipass,
 * cq, source bitrate) and only walk the lookahead down a ladder until the
 * estimated footprint fits the free VRAM with a safety margin.
 */

// Highest lookahead first; the first level that fits wins. 0 disables lookahead.
const LOOKAHEAD_LADDER = [48, 24, 12, 6, 0];

// Require estimated need * this <= free VRAM before choosing a lookahead level.
// Covers CUDA context spikes, multipass buffers and estimation error.
const HEADROOM = 1.5;

// Fixed overhead beyond the surface pool: CUDA context, encoder session,
// multipass scratch and driver bookkeeping. Rough but stable across resolutions.
const OVERHEAD_MIB = 250;

// NVENC surface pool floor when lookahead is off (frameIntervalP * 4, p7 ~ 4).
const MIN_SURFACES = 16;

// frameIntervalP approximation for the p7 preset (B-frames enabled).
const FRAME_INTERVAL_P = 4;

/**
 * Query free VRAM in MiB via nvidia-smi. Returns the smallest free value
 * across all GPUs (the binding constraint), or null when nvidia-smi is
 * missing, fails, or reports nothing usable. spawn is injectable for tests.
 */
// nvidia-smi is a sub-second query; a short cap keeps a wedged driver call from
// stalling the run. On timeout we resolve null (VRAM unknown), matching the
// never-reject contract of this function.
const NVIDIA_SMI_TIMEOUT_MS = 10_000;

export async function queryFreeVramMib({
  spawn: spawnFn = spawn,
  nvidiaSmiPath = 'nvidia-smi',
  timeoutMs = NVIDIA_SMI_TIMEOUT_MS,
} = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(nvidiaSmiPath, [
        '--query-gpu=memory.free',
        '--format=csv,noheader,nounits',
      ]);
    } catch {
      resolve(null);
      return;
    }
    let stdout = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill?.('SIGKILL');
      resolve(null);
    }, timeoutMs);
    child.stdout?.on('data', (d) => { stdout += d; });
    child.stderr?.on('data', () => { /* ignore */ });
    child.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) { resolve(null); return; }
      const values = stdout
        .split('\n')
        .map((line) => Number.parseInt(line.trim(), 10))
        .filter((n) => Number.isFinite(n) && n >= 0);
      resolve(values.length ? Math.min(...values) : null);
    });
  });
}

/**
 * Output dimensions the scale filter produces for a source at targetHeight:
 * width rounded to the nearest multiple of 16 (mirrors the scale expression),
 * height fixed at targetHeight. Mirror mode (targetHeight null) keeps the
 * source dimensions unchanged. Used to size the surface pool.
 */
export function scaledDimensions(width, height, targetHeight) {
  if (targetHeight == null) return { width, height };
  const w = Math.floor((width * targetHeight / height) / 16 + 0.5) * 16;
  return { width: w, height: targetHeight };
}

/**
 * Estimated NVENC VRAM usage in MiB for encoding `width`x`height` at the given
 * lookahead. Surface pool + fixed overhead. Pure; exported for tests.
 */
export function estimateNvencVramMib({ width, height, lookahead }) {
  const surfaces = Math.max(MIN_SURFACES, lookahead + FRAME_INTERVAL_P + 5);
  const surfaceBytes = surfaces * width * height * 1.5; // NV12
  const surfaceMib = surfaceBytes / (1024 * 1024);
  return surfaceMib + OVERHEAD_MIB;
}

/**
 * Pick the highest lookahead whose estimated NVENC footprint fits the free VRAM
 * (with HEADROOM safety margin). Returns null freeVramMib => the default 48
 * (no nvidia-smi means we cannot measure, so keep full quality). Returns 0 when
 * even the smallest level does not fit — best effort; the caller's NVENC->libx265
 * fallback covers a subsequent failure.
 */
export function chooseLookahead({ analysis, targetHeight, freeVramMib }) {
  if (freeVramMib == null) return 48;
  const srcW = analysis?.video?.width;
  const srcH = analysis?.video?.height;
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcH <= 0) return 48;
  const { width, height } = scaledDimensions(srcW, srcH, targetHeight);
  for (const lookahead of LOOKAHEAD_LADDER) {
    const need = estimateNvencVramMib({ width, height, lookahead });
    if (need * HEADROOM <= freeVramMib) return lookahead;
  }
  return 0;
}