import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIT_LADDER, captionFontSize, clampTrim, detectContentBounds, estimateGifBytes, fitAspect, formatTime, frameTimes, gifDelays,
  isVideoFile, layoutCaption, mergeContentBounds, moveCrop, mp4Bitrate, outputFrameCount, outputSize, pickFitStep, resizeCrop,
  videoBaseName,
} from '../../public/js/core/gif-maker.js';
import { GIFEncoder, quantize, applyPalette } from '../../node_modules/gifenc/dist/gifenc.esm.js';

const frame = { width: 1920, height: 1080 };

test('recognises video files by type or extension', () => {
  assert.ok(isVideoFile({ type: 'video/mp4', name: 'a.mp4' }));
  assert.ok(isVideoFile({ type: '', name: 'IMG_0001.MOV' }));
  assert.ok(!isVideoFile({ type: 'image/gif', name: 'a.gif' }));
  assert.ok(!isVideoFile({ type: 'application/pdf', name: 'a.pdf' }));
});

test('output size caps the longest side, never enlarges and stays even', () => {
  assert.deepEqual(outputSize({ width: 1920, height: 800 }, 480), { width: 480, height: 200 });
  assert.deepEqual(outputSize({ width: 607, height: 1080 }, 480), { width: 270, height: 480 });
  assert.deepEqual(outputSize({ width: 281, height: 281 }, 480), { width: 282, height: 282 });
  assert.deepEqual(outputSize({ width: 333, height: 187 }, 480), { width: 334, height: 188 });
});

test('frame times cover the clip, and a boomerang plays back without repeating the ends', () => {
  assert.deepEqual(frameTimes({ start: 1, end: 1.4, fps: 10 }).map((t) => Math.round(t * 10) / 10), [1, 1.1, 1.2, 1.3]);
  const boomerang = frameTimes({ start: 0, end: 0.5, fps: 10, loop: 'boomerang' }).map((t) => Math.round(t * 10));
  assert.deepEqual(boomerang, [0, 1, 2, 3, 4, 3, 2, 1]);
  assert.equal(outputFrameCount(0.5, 10, 'boomerang'), 8);
  assert.equal(outputFrameCount(3, 15), 45);
  assert.equal(frameTimes({ start: 2, end: 2.01, fps: 15 }).length, 1);
});

test('GIF delays alternate so the speed stays right', () => {
  const delays = gifDelays(15, 15);
  assert.ok(delays.every((delay) => delay % 10 === 0));
  assert.equal(delays.reduce((a, b) => a + b, 0), 1000);
  assert.deepEqual(gifDelays(3, 10), [100, 100, 100]);
});

test('trim stays inside the video and between the minimum and maximum length', () => {
  assert.deepEqual(clampTrim({ start: 5, end: 30 }, 60, 'end'), { start: 20, end: 30 });
  assert.deepEqual(clampTrim({ start: 5, end: 30 }, 60, 'start'), { start: 5, end: 15 });
  assert.deepEqual(clampTrim({ start: 10, end: 10.05 }, 60, 'start'), { start: 10, end: 10.2 });
  assert.deepEqual(clampTrim({ start: 59.9, end: 60 }, 60, 'start'), { start: 59.8, end: 60 });
  assert.deepEqual(clampTrim({ start: -3, end: 2 }, 1.5, 'end'), { start: 0, end: 1.5 });
});

test('fitAspect centres the largest rectangle of a ratio', () => {
  assert.deepEqual(fitAspect({ x: 0, y: 140, width: 1920, height: 800 }, 1), { x: 560, y: 140, width: 800, height: 800 });
  assert.deepEqual(fitAspect({ x: 0, y: 0, width: 1080, height: 1920 }, 16 / 9), { x: 0, y: 656.25, width: 1080, height: 607.5 });
  assert.deepEqual(fitAspect({ x: 1, y: 2, width: 3, height: 4 }, null), { x: 1, y: 2, width: 3, height: 4 });
});

test('moving a crop keeps it inside the frame', () => {
  const crop = { x: 100, y: 100, width: 800, height: 800 };
  assert.deepEqual(moveCrop(crop, -500, 50, frame), { x: 0, y: 150, width: 800, height: 800 });
  assert.deepEqual(moveCrop(crop, 5000, 5000, frame), { x: 1120, y: 280, width: 800, height: 800 });
});

test('resizing a crop keeps the opposite corner, the ratio and the frame', () => {
  const crop = { x: 400, y: 200, width: 400, height: 400 };
  assert.deepEqual(resizeCrop(crop, 'se', 1000, 700, frame, 1), { x: 400, y: 200, width: 600, height: 600 });
  // Only 600 px are left above the anchor, so a square stops there.
  assert.deepEqual(resizeCrop(crop, 'nw', -500, -500, frame, 1), { x: 200, y: 0, width: 600, height: 600 });
  assert.deepEqual(resizeCrop(crop, 'ne', 1500, 500, frame, null), { x: 400, y: 500, width: 1100, height: 100 });
  // Too small: held at the minimum side.
  assert.deepEqual(resizeCrop(crop, 'se', 401, 201, frame, null, 32), { x: 400, y: 200, width: 32, height: 32 });
  // 16:9 near the bottom edge is limited by the height left below the anchor.
  const wide = resizeCrop({ x: 0, y: 900, width: 160, height: 90 }, 'se', 1900, 1080, frame, 16 / 9);
  assert.equal(wide.height, 180);
  assert.equal(wide.width, 320);
});

/** An RGBA frame with black bars of the given thickness around a grey picture. */
function letterboxed(width, height, { top = 0, bottom = 0, left = 0, right = 0, picture = 128 } = {}) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside = y >= top && y < height - bottom && x >= left && x < width - right;
      const offset = (y * width + x) * 4;
      data.fill(inside ? picture : 6, offset, offset + 3);
      data[offset + 3] = 255;
    }
  }
  return data;
}

test('finds letterbox and pillarbox bars, and frames that are entirely black', () => {
  assert.deepEqual(detectContentBounds(letterboxed(160, 90, { top: 12, bottom: 12 }), 160, 90), { x: 0, y: 12, width: 160, height: 66, black: false });
  assert.deepEqual(detectContentBounds(letterboxed(160, 90, { left: 20, right: 20 }), 160, 90), { x: 20, y: 0, width: 120, height: 90, black: false });
  assert.equal(detectContentBounds(letterboxed(16, 9, { picture: 0 }), 16, 9).black, true);
  // A small dark detail in the picture doesn't count as a bar.
  const data = letterboxed(160, 90, { top: 10, bottom: 10 });
  for (let x = 0; x < 40; x += 1) data.fill(0, (10 * 160 + x) * 4, (10 * 160 + x) * 4 + 3);
  assert.equal(detectContentBounds(data, 160, 90).y, 10);
});

test('merging bounds takes the union, ignores black frames and snaps thin bars to the edge', () => {
  const merged = mergeContentBounds([
    { x: 0, y: 20, width: 160, height: 50, black: false },
    { x: 0, y: 12, width: 160, height: 66, black: false },
    { x: 0, y: 0, width: 160, height: 90, black: true },
  ], 160, 90);
  assert.deepEqual(merged, { x: 0, y: 12, width: 160, height: 66, black: false });
  assert.deepEqual(mergeContentBounds([{ x: 1, y: 1, width: 158, height: 88, black: false }], 160, 90), { x: 0, y: 0, width: 160, height: 90, black: false });
  assert.equal(mergeContentBounds([{ black: true }], 160, 90).black, true);
});

test('captions wrap into lines and shrink to fit', () => {
  // A fake font where every character is 0.6 em wide.
  const measure = (text, size) => text.length * size * 0.6;
  const short = layoutCaption('hello there', { measure, maxWidth: 1000, fontSize: 40 });
  assert.deepEqual(short, { lines: ['hello there'], fontSize: 40 });
  const wrapped = layoutCaption('when the code works first try', { measure, maxWidth: 400, fontSize: 40 });
  assert.equal(wrapped.lines.length, 2);
  assert.ok(wrapped.lines.every((line) => measure(line, wrapped.fontSize) <= 400));
  const shrunk = layoutCaption('a very long caption that will never fit in two lines at this size', { measure, maxWidth: 300, fontSize: 40 });
  assert.ok(shrunk.fontSize < 40);
  assert.ok(shrunk.fontSize >= 20);
  assert.deepEqual(layoutCaption('   ', { measure, maxWidth: 300, fontSize: 40 }), { lines: [], fontSize: 40 });
  assert.ok(captionFontSize(480, 270, 'meme') > captionFontSize(480, 270, 'subtitle'));
});

test('size estimates scale with pixels, colours and frames, and pick a step that fits', () => {
  const sample = { width: 480, height: 270, colors: 256 };
  const base = estimateGifBytes({ sampleBytes: 10_000, sample, width: 480, height: 270, colors: 256, frames: 45 });
  assert.equal(base, 800 + 450_000);
  const half = estimateGifBytes({ sampleBytes: 10_000, sample, width: 240, height: 270, colors: 16, frames: 45 });
  assert.equal(half, 800 + 450_000 / 2 / 2);
  // Step estimates shrink down the ladder; pick the first under 90% of the limit.
  const sizes = [5e6, 4e6, 3e6, 1.8e6, 1.5e6, 1e6, 0.5e6];
  assert.equal(pickFitStep(2 * 1024 * 1024, (step) => sizes[FIT_LADDER.indexOf(step)]), 3);
  assert.equal(pickFitStep(1, (step) => sizes[FIT_LADDER.indexOf(step)]), FIT_LADDER.length - 1);
  assert.equal(pickFitStep(1e9, (step) => sizes[FIT_LADDER.indexOf(step)], 2), 2);
});

test('MP4 bitrate follows the picture size within limits', () => {
  assert.equal(mp4Bitrate(100, 100, 24), 300_000);
  assert.equal(mp4Bitrate(720, 404, 24), 1_396_224);
  assert.equal(mp4Bitrate(1920, 1080, 30), 2_500_000);
});

test('times and names are formatted for display', () => {
  assert.equal(formatTime(0), '0:00.0');
  assert.equal(formatTime(5.96), '0:06.0');
  assert.equal(formatTime(83.45), '1:23.5');
  assert.equal(formatTime(3723.2), '1:02:03.2');
  assert.equal(videoBaseName('Movie Night.mov'), 'Movie Night');
  assert.equal(videoBaseName('.mp4'), 'clip');
});

test('frames encoded the way the worker does it make a valid looping GIF', () => {
  const width = 8;
  const height = 6;
  const encoder = GIFEncoder();
  const delays = gifDelays(3, 15);
  for (let index = 0; index < 3; index += 1) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < rgba.length; i += 4) rgba.set([index * 100, 50, 200 - index * 50, 255], i);
    const palette = quantize(rgba, 256, { format: 'rgb565' });
    encoder.writeFrame(applyPalette(rgba, palette, 'rgb565'), width, height, { palette, delay: delays[index], repeat: index === 0 ? 0 : undefined });
  }
  encoder.finish();
  const bytes = Buffer.from(encoder.bytes());
  assert.equal(bytes.subarray(0, 6).toString('latin1'), 'GIF89a');
  assert.equal(bytes.readUInt16LE(6), width);
  assert.equal(bytes.readUInt16LE(8), height);
  assert.ok(bytes.includes(Buffer.from('NETSCAPE2.0', 'latin1')), 'loops forever');
  // One graphic control extension (0x21 0xF9) per frame, carrying its delay in hundredths.
  const controls = [];
  for (let i = 0; i < bytes.length - 5; i += 1) if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 4) controls.push(bytes.readUInt16LE(i + 4));
  assert.deepEqual(controls, delays.map((delay) => delay / 10));
  assert.equal(bytes.at(-1), 0x3b);
});
