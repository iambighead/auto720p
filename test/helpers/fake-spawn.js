import { EventEmitter } from 'node:events';

/**
 * Fake spawn for tests. Records every (cmd, args) call and emits canned
 * stdout/stderr/exit code. Supports chunked stdout for progress testing.
 *
 * Options:
 *   stdout  — single stdout string (or use chunks)
 *   chunks  — array of stdout chunks emitted in order
 *   stderr  — stderr string
 *   code    — exit code (default 0)
 *   error   — if set, emit 'error' instead of data/close
 */
export function createFakeSpawn({ stdout = '', chunks = null, stderr = '', code = 0, error = null, hang = false } = {}) {
  const calls = [];

  function spawn(cmd, args) {
    calls.push({ cmd, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout.resume = () => {};
    // A killable child so timeout paths can be exercised; records the signal.
    child.killed = null;
    child.kill = (signal) => { child.killed = signal ?? 'SIGTERM'; };

    if (hang) return child; // never emits data/close; the caller drives it

    queueMicrotask(() => {
      if (error) {
        child.emit('error', error);
        return;
      }
      if (chunks) {
        for (const chunk of chunks) child.stdout.emit('data', Buffer.from(chunk));
      } else if (stdout) {
        child.stdout.emit('data', Buffer.from(stdout));
      }
      if (stderr) child.stderr.emit('data', Buffer.from(stderr));
      child.emit('close', code);
    });

    return child;
  }

  spawn.calls = calls;
  return spawn;
}

/** Build a fake ffprobe JSON stdout for analyzeVideo. */
export function fakeProbeJson({
  height = 1080,
  width = 1920,
  audioCodec = 'aac',
  duration = '10.0',
  subtitles = 0,
  bitRate = '5000000',
  frameRate = '30/1',
  size = '1073741824',
} = {}) {
  const streams = [
    {
      index: 0,
      codec_type: 'video',
      codec_name: 'h264',
      width,
      height,
      pix_fmt: 'yuv420p',
      bit_rate: bitRate,
      avg_frame_rate: frameRate,
    },
  ];
  if (audioCodec !== null) {
    streams.push({ index: 1, codec_type: 'audio', codec_name: audioCodec, channels: 2, sample_rate: '48000' });
  }
  for (let i = 0; i < subtitles; i += 1) {
    streams.push({ index: streams.length, codec_type: 'subtitle', codec_name: 'subrip' });
  }
  return JSON.stringify({ streams, format: { duration, bit_rate: bitRate, size } });
}