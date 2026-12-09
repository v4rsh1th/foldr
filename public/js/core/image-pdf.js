// Decisions for Images to PDF and PDF to Images that don't need a browser:
// which images can be embedded as they are, how each picture is placed on
// its page, how large a rendered page may be, and what the results are called.

import { imageTypeOf } from './image-compress.js';
import { readExif } from './image-metadata.js';
import { sanitizeFilename } from './filenames.js';

// ---- Images to PDF ------------------------------------------------------------------

// Points (1/72 inch), portrait. "image" gives each page the picture's own
// shape and size (at 96 pixels per inch), shrunk to fit on A4 if larger.
export const PDF_PAGE_SIZES = Object.freeze({
  image: [595.28, 841.89],
  a4: [595.28, 841.89],
  letter: [612, 792],
});

// White space around the picture on A4 and Letter pages, in points.
export const PDF_MARGINS = Object.freeze({ none: 0, small: 18, large: 36 });

const PIXELS_PER_POINT = 96 / 72;

// SVGs are drawings that need a size to be chosen, and browsers can't decode
// TIFFs (apart from Safari), so neither is offered.
const UNSUPPORTED = new Set(['image/svg+xml', 'image/tiff']);

export function isPdfImage(file) {
  const type = imageTypeOf(file);
  return Boolean(type) && !UNSUPPORTED.has(type);
}

/**
 * Page size and image placement for a picture of `width` × `height` pixels.
 * Pages turn to landscape for landscape pictures. On A4 and Letter the whole
 * picture is centred inside the margins, scaled up or down to fill them.
 */
export function layoutImagePage(width, height, { pageSize = 'image', margin = 'none' } = {}) {
  const base = PDF_PAGE_SIZES[pageSize];
  if (!base) throw new RangeError(`Unknown page size ${pageSize}`);
  if (!(width > 0 && height > 0)) throw new RangeError('Image dimensions must be positive');
  const [short, long] = base;
  const [boxWidth, boxHeight] = width > height ? [long, short] : [short, long];
  if (pageSize === 'image') {
    const natural = { width: width / PIXELS_PER_POINT, height: height / PIXELS_PER_POINT };
    const scale = Math.min(1, boxWidth / natural.width, boxHeight / natural.height);
    const drawWidth = natural.width * scale;
    const drawHeight = natural.height * scale;
    return { pageWidth: drawWidth, pageHeight: drawHeight, x: 0, y: 0, width: drawWidth, height: drawHeight };
  }
  const inset = PDF_MARGINS[margin];
  if (inset === undefined) throw new RangeError(`Unknown margin ${margin}`);
  const scale = Math.min((boxWidth - 2 * inset) / width, (boxHeight - 2 * inset) / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  return {
    pageWidth: boxWidth,
    pageHeight: boxHeight,
    x: (boxWidth - drawWidth) / 2,
    y: (boxHeight - drawHeight) / 2,
    width: drawWidth,
    height: drawHeight,
  };
}

/**
 * Reads a JPEG's size, number of colour components and EXIF orientation
 * from its headers, or returns null if the bytes aren't a readable JPEG.
 */
export function readJpegInfo(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let orientation = 1;
  let exifSeen = false;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    // Fill bytes and markers without a length.
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = view.getUint16(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    const start = offset + 4;
    // Only the first EXIF segment counts, as in browsers.
    if (!exifSeen && marker === 0xe1 && length >= 8 && String.fromCharCode(...bytes.subarray(start, start + 6)) === 'Exif\0\0') {
      exifSeen = true;
      orientation = readExif(bytes.subarray(start + 6, offset + 2 + length)).orientation;
    }
    // Start of frame: every SOFn except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) return null;
      return {
        bitsPerComponent: bytes[start],
        height: view.getUint16(start + 1),
        width: view.getUint16(start + 3),
        components: bytes[start + 5],
        orientation,
      };
    }
    offset += 2 + length;
  }
  return null;
}

/**
 * True when a JPEG can go into a PDF byte for byte: an upright, 8-bit
 * greyscale or RGB image. Rotated photos are redrawn upright, and CMYK
 * JPEGs are redrawn because PDF readers disagree about their colours.
 */
export function canEmbedJpegAsIs(info) {
  return Boolean(info) && info.width > 0 && info.height > 0 && info.orientation === 1
    && info.bitsPerComponent === 8 && (info.components === 1 || info.components === 3);
}

/** "Holiday.heic" -> "Holiday.pdf"; several images together -> "images.pdf". */
export function imagesPdfName(names) {
  if (names.length !== 1) return 'images.pdf';
  const stem = String(names[0] ?? '').replace(/\.[a-z0-9]{1,5}$/i, '');
  return sanitizeFilename(stem, { fallback: 'image' });
}

// ---- PDF to Images ------------------------------------------------------------------

// Pixels per inch. PDF pages are measured in points, 72 to the inch.
export const RENDER_RESOLUTIONS = Object.freeze([
  { ppi: 72, label: 'Screen (72 ppi), smallest files' },
  { ppi: 150, label: 'Standard (150 ppi)' },
  { ppi: 300, label: 'High (300 ppi), for printing' },
]);

// The largest canvas every current browser can draw: Safari on iPhone and
// iPad allows 16.7 million pixels, and all browsers allow 16,384 per side.
export const CANVAS_LIMITS = Object.freeze({ maxPixels: 16_777_216, maxSide: 16_384 });

/**
 * The scale and pixel size to render a `width` × `height` point page at
 * `ppi`, made smaller if it wouldn't fit on a canvas. `capped` says so.
 */
export function renderSize(width, height, ppi, { maxPixels = CANVAS_LIMITS.maxPixels, maxSide = CANVAS_LIMITS.maxSide } = {}) {
  const scale = ppi / 72;
  const w = width * scale;
  const h = height * scale;
  const limit = Math.min(1, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
  return {
    scale: scale * limit,
    width: Math.max(1, Math.floor(w * limit)),
    height: Math.max(1, Math.floor(h * limit)),
    capped: limit < 1,
  };
}

/** "Report.pdf", page 7 of 120, as PNG -> "Report-page-007.png". Padding keeps the files in order. */
export function pageImageName(sourceName, pageNumber, pageCount, extension) {
  const stem = String(sourceName ?? '').replace(/\.pdf$/i, '');
  const digits = String(pageCount).length;
  return sanitizeFilename(`${stem || 'document'}-page-${String(pageNumber).padStart(digits, '0')}`, { extension });
}
