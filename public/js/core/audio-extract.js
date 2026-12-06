// Video to Audio logic that doesn't touch the DOM: output formats, sample
// conversion, WAV writing, size estimates and output names. Kept pure so it
// can be unit-tested in Node.

import { AUDIO } from '../config.js';

export const AUDIO_FORMATS = [
  { id: 'mp3', title: 'MP3', description: 'Plays everywhere: phones, cars, music apps. Much smaller.', extension: '.mp3', type: 'audio/mpeg' },
  { id: 'wav', title: 'WAV', description: 'Uncompressed, for editing in audio software. Very large.', extension: '.wav', type: 'audio/wav' },
];

export const MP3_QUALITIES = [
  { id: '128', kbps: 128, label: 'Standard (128 kbps)' },
  { id: '192', kbps: 192, label: 'High (192 kbps)' },
  { id: '320', kbps: 320, label: 'Best (320 kbps)' },
];

export const CHANNEL_MODES = [
  { id: 'stereo', label: 'Stereo', channels: 2 },
  { id: 'mono', label: 'Mono (half the size)', channels: 1 },
];

export const formatById = (id) => AUDIO_FORMATS.find((format) => format.id === id) ?? AUDIO_FORMATS[0];

/**
 * Converts float samples (-1…1) to 16-bit PCM. With several input channels
 * and `mono`, they are averaged into one. Returns the channels and the peak
 * absolute sample, so a silent soundtrack can be pointed out.
 */
export function toPcm16(channels, { mono = false } = {}) {
  const length = channels[0]?.length ?? 0;
  const sources = mono && channels.length > 1 ? [channels] : channels.map((channel) => [channel]);
  let peak = 0;
  const output = sources.map((group) => {
    const pcm = new Int16Array(length);
    const scale = 1 / group.length;
    for (let i = 0; i < length; i += 1) {
      let sample = 0;
      for (const channel of group) sample += channel[i];
      sample *= scale;
      if (sample > 1) sample = 1;
      else if (sample < -1) sample = -1;
      const magnitude = sample < 0 ? -sample : sample;
      if (magnitude > peak) peak = magnitude;
      pcm[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
    }
    return pcm;
  });
  return { channels: output, peak };
}

/** True when the loudest sample is below about -60 dB, i.e. nothing audible. */
export const isSilent = (peak) => peak < AUDIO.silencePeak;

/** A 16-bit PCM WAV file from one or two Int16 channels. */
export function encodeWav(channels, sampleRate) {
  const count = channels.length;
  const frames = channels[0]?.length ?? 0;
  const dataBytes = frames * count * 2;
  if (44 + dataBytes > 0xffffffff) throw new RangeError('Too long for a WAV file.');
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const ascii = (offset, text) => { for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i); };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * 2, true);
  view.setUint16(32, count * 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  // Interleave the channels, little-endian.
  const samples = new Int16Array(bytes.buffer, 44, frames * count);
  if (count === 1) samples.set(channels[0]);
  else {
    for (let i = 0; i < frames; i += 1) {
      for (let c = 0; c < count; c += 1) samples[i * count + c] = channels[c][i];
    }
  }
  return bytes;
}

/** Expected output size in bytes, or null when the length isn't known. */
export function estimateBytes({ duration, format, kbps, channels }) {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  if (format === 'wav') return Math.round(44 + duration * AUDIO.sampleRate * channels * 2);
  // A constant-bitrate MP3 is the same size whether it's mono or stereo.
  return Math.round(duration * kbps * 125);
}

/** "Holiday clip.mov" → "Holiday clip.mp3". */
export function audioFileName(videoName, extension) {
  const base = String(videoName ?? '').replace(/\.[a-z0-9]{1,5}$/i, '') || 'audio';
  return `${base}${extension}`;
}

/** 0:07, 3:25, 1:02:03. */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
