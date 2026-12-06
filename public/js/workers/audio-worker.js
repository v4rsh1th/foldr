// Video to Audio worker: encodes the decoded soundtrack (16-bit PCM, one or
// two channels) as an MP3 with lamejs, or writes it as a WAV, off the main
// thread. It speaks the same message protocol as the PDF worker, so
// PdfWorkerClient drives it, and reports progress while encoding.

import { AUDIO, LAMEJS_VERSION } from '../config.js';
import { encodeWav } from '../core/audio-extract.js';

class AudioError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

let lamejs = null;

// lamejs (LGPL) is kept as a separate, unmodified file and only fetched the
// first time an MP3 is made.
async function loadLamejs() {
  lamejs ??= await import(`../../vendor/lamejs@${LAMEJS_VERSION}/lamejs.js`);
  return lamejs;
}

const handlers = {
  async encode({ channels, sampleRate, format, kbps }, { progress }) {
    const frames = channels[0]?.length ?? 0;
    if (!frames) throw new AudioError('empty', 'The video’s soundtrack is empty.');
    if (format === 'wav') {
      progress({ done: 0, total: 1 });
      const bytes = encodeWav(channels, sampleRate);
      progress({ done: 1, total: 1 });
      return { blob: new Blob([bytes], { type: 'audio/wav' }) };
    }

    const { Mp3Encoder } = await loadLamejs();
    const [left, right] = channels;
    const encoder = new Mp3Encoder(channels.length, sampleRate, kbps);
    const parts = [];
    const step = AUDIO.mp3ChunkFrames;
    let lastReport = 0;
    for (let start = 0; start < frames; start += step) {
      const end = Math.min(frames, start + step);
      const chunk = right
        ? encoder.encodeBuffer(left.subarray(start, end), right.subarray(start, end))
        : encoder.encodeBuffer(left.subarray(start, end));
      if (chunk.length) parts.push(new Uint8Array(chunk));
      const now = performance.now();
      if (now - lastReport > 100) {
        lastReport = now;
        progress({ done: end, total: frames });
      }
    }
    const tail = encoder.flush();
    if (tail.length) parts.push(new Uint8Array(tail));
    progress({ done: frames, total: frames });
    return { blob: new Blob(parts, { type: 'audio/mpeg' }) };
  },
};

function serializeError(error) {
  if (error instanceof AudioError) return { code: error.code, message: error.message };
  if (error instanceof RangeError || /allocation failed|out of memory|invalid array length|invalid typed array length/i.test(error?.message ?? '')) {
    return { code: 'memory', message: 'Your browser ran out of memory. Close other tabs, choose MP3 or Mono, or try a shorter video.' };
  }
  return { code: 'internal', message: 'Something went wrong while making the audio file.' };
}

self.addEventListener('message', async (event) => {
  const { id, type, payload } = event.data;
  const handler = handlers[type];
  try {
    if (!handler) throw new Error(`Unknown request ${type}`);
    const progress = (info) => self.postMessage({ id, type: 'progress', progress: info });
    self.postMessage({ id, type: 'result', result: await handler(payload, { progress }) });
  } catch (error) {
    const log = error instanceof AudioError ? console.info : console.error;
    log(`Foldr audio worker: ${type} failed:`, error?.name, error?.code ?? '', error?.message);
    self.postMessage({ id, type: 'error', error: serializeError(error) });
  }
});
