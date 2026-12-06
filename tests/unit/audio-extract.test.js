import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toPcm16, isSilent, encodeWav, estimateBytes, audioFileName, formatDuration, formatById,
} from '../../public/js/core/audio-extract.js';

test('toPcm16 converts floats to 16-bit and clips out-of-range samples', () => {
  const { channels, peak } = toPcm16([new Float32Array([0, 1, -1, 0.5, 2, -3])]);
  assert.equal(channels.length, 1);
  assert.deepEqual([...channels[0]], [0, 32767, -32768, 16384, 32767, -32768]);
  assert.equal(peak, 1);
});

test('toPcm16 keeps stereo, or averages it into mono', () => {
  const left = new Float32Array([0.5, -0.5]);
  const right = new Float32Array([0.5, 0.5]);
  const stereo = toPcm16([left, right]);
  assert.equal(stereo.channels.length, 2);
  assert.deepEqual([...stereo.channels[1]], [16384, 16384]);
  const mono = toPcm16([left, right], { mono: true });
  assert.equal(mono.channels.length, 1);
  assert.deepEqual([...mono.channels[0]], [16384, 0]);
  assert.equal(mono.peak, 0.5);
});

test('isSilent spots a soundtrack with nothing audible', () => {
  assert.equal(isSilent(toPcm16([new Float32Array(100)]).peak), true);
  assert.equal(isSilent(0.0005), true);
  assert.equal(isSilent(0.2), false);
});

test('encodeWav writes a valid interleaved 16-bit PCM file', () => {
  const left = new Int16Array([1, 2, 3]);
  const right = new Int16Array([-1, -2, -3]);
  const bytes = encodeWav([left, right], 44100);
  const view = new DataView(bytes.buffer);
  const text = (offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  assert.equal(bytes.length, 44 + 3 * 2 * 2);
  assert.equal(text(0), 'RIFF');
  assert.equal(view.getUint32(4, true), bytes.length - 8);
  assert.equal(text(8), 'WAVE');
  assert.equal(text(12), 'fmt ');
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint32(28, true), 44100 * 4);
  assert.equal(view.getUint16(32, true), 4);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(text(36), 'data');
  assert.equal(view.getUint32(40, true), 12);
  const samples = [0, 1, 2, 3, 4, 5].map((i) => view.getInt16(44 + i * 2, true));
  assert.deepEqual(samples, [1, -1, 2, -2, 3, -3]);
});

test('encodeWav writes mono samples as they are', () => {
  const bytes = encodeWav([new Int16Array([5, -5])], 22050);
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getInt16(44, true), 5);
  assert.equal(view.getInt16(46, true), -5);
});

test('estimateBytes follows the bitrate for MP3 and the sample size for WAV', () => {
  // 60 s at 128 kbps = 960,000 bytes, mono or stereo.
  assert.equal(estimateBytes({ duration: 60, format: 'mp3', kbps: 128, channels: 2 }), 960_000);
  assert.equal(estimateBytes({ duration: 60, format: 'mp3', kbps: 128, channels: 1 }), 960_000);
  assert.equal(estimateBytes({ duration: 1, format: 'wav', channels: 2 }), 44 + 44100 * 4);
  assert.equal(estimateBytes({ duration: Infinity, format: 'mp3', kbps: 128, channels: 2 }), null);
  assert.equal(estimateBytes({ duration: NaN, format: 'wav', channels: 2 }), null);
});

test('audioFileName swaps the video extension for the audio one', () => {
  assert.equal(audioFileName('Holiday clip.mov', '.mp3'), 'Holiday clip.mp3');
  assert.equal(audioFileName('talk.final.mp4', '.wav'), 'talk.final.wav');
  assert.equal(audioFileName('', '.mp3'), 'audio.mp3');
});

test('formatDuration reads like a media player', () => {
  assert.equal(formatDuration(7.4), '0:07');
  assert.equal(formatDuration(205), '3:25');
  assert.equal(formatDuration(3723), '1:02:03');
  assert.equal(formatDuration(NaN), '');
});

test('formatById falls back to MP3', () => {
  assert.equal(formatById('wav').extension, '.wav');
  assert.equal(formatById('nope').id, 'mp3');
});
