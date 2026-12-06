// GIF maker worker: turns the frames the page captures into a GIF (with
// gifenc) or an MP4 (with WebCodecs' H.264 encoder and Foldr's own MP4
// writer), off the main thread. It speaks the same message protocol as the
// PDF worker, so PdfWorkerClient drives it. One file is made at a time:
// `begin`, then a `frame` request per frame, then `finish`.

import { GIFENC_VERSION } from '../config.js';
import { gifDelays } from '../core/gif-maker.js';
import { writeMp4 } from '../core/mp4-mux.js';

class GifError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// H.264 Main, then Constrained Baseline, both level 3.1 (up to 1280 × 720).
const AVC_CODECS = ['avc1.4d401f', 'avc1.42e01f'];
const TIMESCALE = 90_000;

let gifenc = null;
let job = null;

async function loadGifenc() {
  gifenc ??= await import(`../../vendor/gifenc@${GIFENC_VERSION}/gifenc.esm.js`);
  return gifenc;
}

async function supportedAvcConfig(width, height, bitrate, fps) {
  if (typeof VideoEncoder !== 'function' || typeof VideoFrame !== 'function') return null;
  for (const codec of AVC_CODECS) {
    const config = { codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' };
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      // Not supported in this browser; try the next profile.
    }
  }
  return null;
}

function encodeGifFrame(encoder, { pixels, width, height, colors, delay, first }) {
  const { quantize, applyPalette } = gifenc;
  const rgba = new Uint8ClampedArray(pixels);
  // A palette per frame keeps colours accurate when the scene changes.
  const palette = quantize(rgba, colors, { format: 'rgb565' });
  const index = applyPalette(rgba, palette, 'rgb565');
  encoder.writeFrame(index, width, height, { palette, delay, repeat: first ? 0 : undefined });
}

const handlers = {
  async capabilities() {
    // A typical Instagram-preset size, so the answer matches what will be asked for.
    return { mp4: Boolean(await supportedAvcConfig(720, 404, 1_400_000, 24)) };
  },

  async begin({ format, width, height, fps, colors, bitrate, frames }) {
    job?.encoder?.close?.();
    job = null;
    if (format === 'gif') {
      const { GIFEncoder } = await loadGifenc();
      job = { format, width, height, colors, delays: gifDelays(frames, fps), encoder: GIFEncoder(), written: 0 };
      return { ok: true };
    }
    const config = await supportedAvcConfig(width, height, bitrate, fps);
    if (!config) throw new GifError('unsupported', 'This browser can’t create MP4 videos. Choose iMessage or Small file to make a GIF instead.');
    const state = { format, fps, samples: [], avcC: null, error: null, written: 0 };
    state.encoder = new VideoEncoder({
      output(chunk, metadata) {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        if (metadata?.decoderConfig?.description && !state.avcC) {
          const description = metadata.decoderConfig.description;
          state.avcC = new Uint8Array(ArrayBuffer.isView(description) ? description.buffer.slice(description.byteOffset, description.byteOffset + description.byteLength) : description.slice(0));
        }
        state.samples.push({ data, key: chunk.type === 'key', duration: Math.round(TIMESCALE / fps) });
      },
      error(error) {
        state.error = error;
      },
    });
    state.encoder.configure(config);
    state.width = width;
    state.height = height;
    job = state;
    return { ok: true };
  },

  async frame({ pixels, bitmap }) {
    if (!job) throw new Error('No file has been started.');
    const index = job.written;
    job.written += 1;
    if (job.format === 'gif') {
      encodeGifFrame(job.encoder, { pixels, width: job.width, height: job.height, colors: job.colors, delay: job.delays[index] ?? job.delays.at(-1), first: index === 0 });
      return { bytes: job.encoder.bytesView().length };
    }
    if (job.error) throw job.error;
    const duration = 1_000_000 / job.fps;
    const frame = new VideoFrame(bitmap, { timestamp: Math.round(index * duration), duration: Math.round(duration) });
    // A key frame every two seconds, so players can seek.
    job.encoder.encode(frame, { keyFrame: index % (job.fps * 2) === 0 });
    frame.close();
    bitmap.close();
    // Don't let unencoded frames pile up in memory.
    while (job.encoder.encodeQueueSize > 4) {
      await new Promise((resolve) => job.encoder.addEventListener('dequeue', resolve, { once: true }));
    }
    return { bytes: job.samples.reduce((sum, sample) => sum + sample.data.length, 0) };
  },

  async finish() {
    if (!job) throw new Error('No file has been started.');
    const current = job;
    job = null;
    if (current.format === 'gif') {
      current.encoder.finish();
      return { blob: new Blob([current.encoder.bytes()], { type: 'image/gif' }) };
    }
    await current.encoder.flush();
    current.encoder.close();
    if (current.error) throw current.error;
    if (!current.avcC) throw new GifError('encode', 'The video encoder didn’t produce any frames.');
    const bytes = writeMp4({ width: current.width, height: current.height, timescale: TIMESCALE, avcC: current.avcC, samples: current.samples });
    return { blob: new Blob([bytes], { type: 'video/mp4' }) };
  },

  /** Average encoded size of one GIF frame, from a few sample frames. */
  async estimate({ frames, colors }) {
    const { GIFEncoder } = await loadGifenc();
    let total = 0;
    for (const { pixels, width, height } of frames) {
      const encoder = GIFEncoder();
      encodeGifFrame(encoder, { pixels, width, height, colors, delay: 70, first: true });
      encoder.finish();
      // Leave out the header, the looping block and the trailer, which a GIF has only once.
      total += Math.max(0, encoder.bytesView().length - 32);
    }
    return { bytesPerFrame: total / Math.max(1, frames.length) };
  },
};

function serializeError(error) {
  if (error instanceof GifError) return { code: error.code, message: error.message };
  if (/allocation failed|out of memory|invalid array length|invalid typed array length/i.test(error?.message ?? '')) {
    return { code: 'memory', message: 'Your browser ran out of memory. Close other tabs, or make the clip shorter.' };
  }
  if (error?.name === 'EncodingError' || error?.name === 'NotSupportedError') {
    return { code: 'encode', message: 'The video encoder stopped working. Try again, or make a GIF instead.' };
  }
  return { code: 'internal', message: 'Something went wrong while making this file.' };
}

self.addEventListener('message', async (event) => {
  const { id, type, payload } = event.data;
  const handler = handlers[type];
  try {
    if (!handler) throw new Error(`Unknown request ${type}`);
    self.postMessage({ id, type: 'result', result: await handler(payload) });
  } catch (error) {
    const log = error instanceof GifError ? console.info : console.error;
    log(`Foldr GIF worker: ${type} failed:`, error?.name, error?.code ?? '', error?.message);
    self.postMessage({ id, type: 'error', error: serializeError(error) });
  }
});
