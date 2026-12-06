// GIF maker logic that doesn't touch the DOM: output presets, which frames
// to capture, crop geometry, black-bar detection, caption layout and size
// estimates. Kept pure so it can be unit-tested in Node.

import { GIF } from '../config.js';

export const VIDEO_ACCEPT = 'video/*,.mp4,.m4v,.mov,.webm,.mkv';

const VIDEO_EXTENSIONS = /\.(mp4|m4v|mov|webm|mkv|ogv)$/i;

export function isVideoFile(file) {
  return (file?.type ?? '').startsWith('video/') || VIDEO_EXTENSIONS.test(file?.name ?? '');
}

/** Size limits offered by the "Small file" preset. */
export const SIZE_LIMITS = [1, 2, 5, 10].map((mb) => ({ id: String(mb), bytes: mb * 1024 * 1024, label: `Under ${mb} MB` }));

// Steps tried, in order, to fit a GIF under a size limit. The first step is
// the iMessage preset, so a short clip that already fits loses nothing.
export const FIT_LADDER = [
  { maxSide: 480, fps: 15, colors: 256 },
  { maxSide: 420, fps: 12, colors: 256 },
  { maxSide: 360, fps: 12, colors: 128 },
  { maxSide: 320, fps: 10, colors: 128 },
  { maxSide: 280, fps: 10, colors: 64 },
  { maxSide: 240, fps: 8, colors: 64 },
  { maxSide: 200, fps: 8, colors: 32 },
];

export const PRESETS = {
  imessage: { id: 'imessage', format: 'gif', maxSide: 480, fps: 15, colors: 256 },
  instagram: { id: 'instagram', format: 'mp4', maxSide: 720, fps: 24 },
  small: { id: 'small', format: 'gif', ...FIT_LADDER[0] },
};

export const CROP_ASPECTS = [
  { id: 'whole', label: 'Whole picture', ratio: null },
  { id: 'square', label: 'Square', ratio: 1 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: 'free', label: 'Free', ratio: null },
];

export const CAPTION_STYLES = ['meme', 'subtitle'];

const even = (value) => Math.max(2, Math.round(value / 2) * 2);

/**
 * Output dimensions for a crop: the longest side is at most `maxSide`, the
 * picture is never enlarged, and both sides are even (H.264 needs that, and
 * it costs a GIF nothing).
 */
export function outputSize(crop, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(crop.width, crop.height));
  return { width: even(crop.width * scale), height: even(crop.height * scale) };
}

/** Number of distinct frames captured for a clip. */
export function frameCount(duration, fps) {
  return Math.max(1, Math.round(duration * fps));
}

/** Frames in the finished file: a boomerang plays them forward, then backward without repeating the ends. */
export function outputFrameCount(duration, fps, loop = 'forward') {
  const count = frameCount(duration, fps);
  return loop === 'boomerang' && count > 2 ? count * 2 - 2 : count;
}

/** Times (in seconds) to capture, in the order they appear in the output. */
export function frameTimes({ start, end, fps, loop = 'forward' }) {
  const count = frameCount(end - start, fps);
  const forward = Array.from({ length: count }, (_, index) => start + index / fps);
  if (loop !== 'boomerang' || count <= 2) return forward;
  return forward.concat(forward.slice(1, -1).reverse());
}

/**
 * GIF frame delays in milliseconds. GIFs store hundredths of a second, so
 * the delays alternate (e.g. 70, 60, 70 ms at 15 fps) to keep the overall
 * speed right instead of drifting.
 */
export function gifDelays(count, fps) {
  return Array.from({ length: count }, (_, index) => (Math.round(((index + 1) * 100) / fps) - Math.round((index * 100) / fps)) * 10);
}

/** Keeps a trim range valid: inside the video, at least the minimum and at most the maximum length. */
export function clampTrim({ start, end }, duration, moved = 'end') {
  const max = Math.min(GIF.maxClipSeconds, duration);
  const min = Math.min(GIF.minClipSeconds, duration);
  let s = Math.min(Math.max(0, start), duration);
  let e = Math.min(Math.max(0, end), duration);
  if (moved === 'start') {
    s = Math.min(s, duration - min);
    if (e - s < min) e = s + min;
    if (e - s > max) e = s + max;
  } else {
    e = Math.max(e, min);
    if (e - s < min) s = e - min;
    if (e - s > max) s = e - max;
  }
  return { start: Math.max(0, s), end: Math.min(duration, e) };
}

/** The largest rectangle with `ratio` (width / height) centred in `bounds`. */
export function fitAspect(bounds, ratio) {
  if (!ratio) return { ...bounds };
  let width = bounds.width;
  let height = width / ratio;
  if (height > bounds.height) {
    height = bounds.height;
    width = height * ratio;
  }
  return {
    x: bounds.x + (bounds.width - width) / 2,
    y: bounds.y + (bounds.height - height) / 2,
    width,
    height,
  };
}

/** Moves a crop by (dx, dy), keeping it inside the frame. */
export function moveCrop(crop, dx, dy, frame) {
  return {
    ...crop,
    x: Math.min(Math.max(0, crop.x + dx), frame.width - crop.width),
    y: Math.min(Math.max(0, crop.y + dy), frame.height - crop.height),
  };
}

/**
 * Resizes a crop by dragging one `corner` ('nw', 'ne', 'sw' or 'se') to
 * (px, py). The opposite corner stays put; a fixed `ratio` is kept.
 */
export function resizeCrop(crop, corner, px, py, frame, ratio = null, minSide = 32) {
  const left = corner.includes('w');
  const top = corner.includes('n');
  const anchorX = left ? crop.x + crop.width : crop.x;
  const anchorY = top ? crop.y + crop.height : crop.y;
  const maxWidth = left ? anchorX : frame.width - anchorX;
  const maxHeight = top ? anchorY : frame.height - anchorY;
  let width = Math.min(Math.max(minSide, Math.abs(anchorX - px)), maxWidth);
  let height = Math.min(Math.max(minSide, Math.abs(anchorY - py)), maxHeight);
  if (ratio) {
    // Follow whichever side the pointer moved further along, then shrink
    // to fit the frame.
    if (width / height > ratio) height = width / ratio;
    else width = height * ratio;
    if (width > maxWidth) {
      width = maxWidth;
      height = width / ratio;
    }
    if (height > maxHeight) {
      height = maxHeight;
      width = height * ratio;
    }
  }
  return {
    x: left ? anchorX - width : anchorX,
    y: top ? anchorY - height : anchorY,
    width,
    height,
  };
}

/** Scales a crop given in one frame size to another (e.g. analysis copy to full video). */
export function scaleRect(rect, factor) {
  return { x: rect.x * factor, y: rect.y * factor, width: rect.width * factor, height: rect.height * factor };
}

const luminance = (data, offset) => (data[offset] * 54 + data[offset + 1] * 183 + data[offset + 2] * 19) >> 8;

/**
 * Finds black bars (letterboxing and pillarboxing) in an RGBA frame. A row
 * or column counts as a bar when almost all of it is near black. Returns the
 * picture's bounds, and `black: true` when the whole frame is dark, which
 * usually means a screen recording of a copy-protected app.
 */
export function detectContentBounds(data, width, height, { threshold = 28, coverage = 0.98 } = {}) {
  const darkRow = (y) => {
    let dark = 0;
    for (let x = 0; x < width; x += 1) if (luminance(data, (y * width + x) * 4) < threshold) dark += 1;
    return dark >= width * coverage;
  };
  const darkColumn = (x, top, bottom) => {
    let dark = 0;
    for (let y = top; y < bottom; y += 1) if (luminance(data, (y * width + x) * 4) < threshold) dark += 1;
    return dark >= (bottom - top) * coverage;
  };
  let top = 0;
  while (top < height && darkRow(top)) top += 1;
  if (top === height) return { x: 0, y: 0, width, height, black: true };
  let bottom = height;
  while (bottom > top && darkRow(bottom - 1)) bottom -= 1;
  let left = 0;
  while (left < width && darkColumn(left, top, bottom)) left += 1;
  let right = width;
  while (right > left && darkColumn(right - 1, top, bottom)) right -= 1;
  return { x: left, y: top, width: right - left, height: bottom - top, black: false };
}

/**
 * Combines content bounds found in several frames. A dark scene can look
 * like a bar, so the picture is the union of every frame's bounds. Bars
 * thinner than 2% of the frame are ignored (encoder edge noise).
 */
export function mergeContentBounds(list, width, height) {
  const pictures = list.filter((bounds) => !bounds.black);
  if (!pictures.length) return { x: 0, y: 0, width, height, black: true };
  let left = Math.min(...pictures.map((b) => b.x));
  let top = Math.min(...pictures.map((b) => b.y));
  let right = Math.max(...pictures.map((b) => b.x + b.width));
  let bottom = Math.max(...pictures.map((b) => b.y + b.height));
  if (left < width * 0.02) left = 0;
  if (width - right < width * 0.02) right = width;
  if (top < height * 0.02) top = 0;
  if (height - bottom < height * 0.02) bottom = height;
  return { x: left, y: top, width: right - left, height: bottom - top, black: false };
}

/**
 * Splits caption text into lines that fit `maxWidth`, shrinking the font
 * until the text fits in `maxLines`. `measure(text, fontSize)` returns the
 * rendered width. Words longer than a line are kept whole and shrink the font.
 */
export function layoutCaption(text, { measure, maxWidth, fontSize, minFontSize = fontSize * 0.5, maxLines = 2 }) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { lines: [], fontSize };
  let size = fontSize;
  for (;;) {
    const lines = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (!line || measure(candidate, size) <= maxWidth) line = candidate;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
    const fits = lines.length <= maxLines && lines.every((item) => measure(item, size) <= maxWidth);
    if (fits || size <= minFontSize) return { lines, fontSize: size };
    size = Math.max(minFontSize, size * 0.9);
  }
}

/** Caption font size for a frame of the given size and style. */
export function captionFontSize(width, height, style) {
  const base = Math.min(width, height * 1.6);
  return style === 'subtitle' ? Math.max(10, base * 0.065) : Math.max(12, base * 0.1);
}

const bitsFor = (colors) => Math.log2(colors);

/**
 * Estimated GIF size from sampled frames. `sampleBytes` is the average
 * encoded size of one frame measured at `sample` (width, height, colors).
 * LZW output grows with the pixel count and the bits per pixel, which is
 * close enough to compare settings and to pick a step of FIT_LADDER.
 */
export function estimateGifBytes({ sampleBytes, sample, width, height, colors, frames }) {
  const pixels = (width * height) / (sample.width * sample.height);
  const bits = bitsFor(colors) / bitsFor(sample.colors);
  return Math.round(800 + sampleBytes * pixels * bits * frames);
}

/**
 * H.264 bitrate for a clip: about 0.2 bits per pixel per frame (sharp for
 * film at this size), between 300 kbps and 2.5 Mbps.
 */
export function mp4Bitrate(width, height, fps) {
  return Math.round(Math.min(2_500_000, Math.max(300_000, width * height * fps * 0.2)));
}

export function estimateMp4Bytes({ bitrate, seconds }) {
  return Math.round((bitrate * seconds) / 8 + 4096);
}

/**
 * The first FIT_LADDER step whose estimate fits `limit` with some headroom.
 * `estimate(step)` returns that step's estimated size. Falls back to the
 * smallest step.
 */
export function pickFitStep(limit, estimate, from = 0, headroom = 0.9) {
  for (let index = from; index < FIT_LADDER.length; index += 1) {
    if (estimate(FIT_LADDER[index]) <= limit * headroom) return index;
  }
  return FIT_LADDER.length - 1;
}

/** "0:03.4", or "1:02:03.4" for long videos. */
export function formatTime(seconds) {
  const total = Math.round(Math.max(0, seconds) * 10);
  const tenths = total % 10;
  const whole = Math.floor(total / 10);
  const s = String(whole % 60).padStart(2, '0');
  const m = Math.floor(whole / 60) % 60;
  const hours = Math.floor(whole / 3600);
  return hours ? `${hours}:${String(m).padStart(2, '0')}:${s}.${tenths}` : `${m}:${s}.${tenths}`;
}

export function formatSeconds(seconds) {
  return `${seconds.toFixed(1)} s`;
}

/** "Movie Night.mov" -> "Movie Night". */
export function videoBaseName(name) {
  return String(name ?? '').replace(/\.[a-z0-9]{2,5}$/i, '') || 'clip';
}
