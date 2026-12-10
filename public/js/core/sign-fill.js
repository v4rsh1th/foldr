// Decisions for Sign & Fill that don't need a browser: where things placed
// on a page as it's displayed end up in the PDF, where a form field shows on
// the displayed page, which text the PDF's standard font can write, and what
// the result is called.
//
// Positions on a displayed page are fractions of its width and height,
// measured from the top left, so they don't depend on how large the page is
// drawn on screen. `box` is the page's visible area (its crop box) as
// { x, y, width, height } in PDF points, unrotated; `rotation` is the page's
// /Rotate, 0, 90, 180 or 270 degrees clockwise.

import { textLayerMatrix } from './ocr-pdf.js';

/** The page's size as displayed, in points. */
export function displaySize(box, rotation) {
  const turned = rotation === 90 || rotation === 270;
  return { width: turned ? box.height : box.width, height: turned ? box.width : box.height };
}

/**
 * The PDF point for a point on the displayed page, given in points from the
 * displayed page's bottom left (`across`, `up`).
 */
export function displayToPdf(box, rotation, across, up) {
  const size = displaySize(box, rotation);
  const [a, b, c, d, e, f] = textLayerMatrix(box, rotation, size.width, size.height);
  return { x: a * across + c * up + e, y: b * across + d * up + f };
}

/**
 * Where to draw something filling `rect` ({ left, top, width, height } as
 * fractions of the displayed page) so that it shows upright: the PDF point
 * for its displayed bottom-left corner, its size in points, and the
 * anticlockwise turn to draw it with (which undoes the page's rotation).
 */
export function placeOnPage(box, rotation, rect) {
  const size = displaySize(box, rotation);
  const width = rect.width * size.width;
  const height = rect.height * size.height;
  const corner = displayToPdf(box, rotation, rect.left * size.width, (1 - rect.top - rect.height) * size.height);
  return { ...corner, width, height, rotate: rotation };
}

/**
 * Where a rectangle in PDF points (a form field's widget) shows on the
 * displayed page, as fractions from its top left.
 */
export function pdfRectToDisplay(box, rotation, rect) {
  const size = displaySize(box, rotation);
  const corners = [[rect.x, rect.y], [rect.x + rect.width, rect.y], [rect.x, rect.y + rect.height], [rect.x + rect.width, rect.y + rect.height]]
    .map(([x, y]) => {
      const dx = x - box.x;
      const dy = y - box.y;
      switch (rotation) {
        case 0: return [dx, dy];
        case 90: return [dy, box.width - dx];
        case 180: return [box.width - dx, box.height - dy];
        case 270: return [box.height - dy, dx];
        default: throw new RangeError(`Rotation must be a multiple of 90 degrees, not ${rotation}`);
      }
    });
  const across = corners.map(([u]) => u);
  const up = corners.map(([, v]) => v);
  return {
    left: Math.min(...across) / size.width,
    top: 1 - Math.max(...up) / size.height,
    width: (Math.max(...across) - Math.min(...across)) / size.width,
    height: (Math.max(...up) - Math.min(...up)) / size.height,
  };
}

// Text placed on a page is drawn in a line box this many times its font
// size, with the baseline this far up from the bottom of the box. These
// match how the page shows it (Arial/Helvetica in a 1.25 line height).
export const TEXT_LINE_HEIGHT = 1.25;
export const TEXT_BASELINE = 0.26;

// Characters outside printable ASCII and Latin-1 that the standard PDF fonts
// can still write (WinAnsiEncoding).
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');

/**
 * True when Helvetica, the font every PDF reader has, can write `text`.
 * Other text (Greek, Cyrillic, Chinese, emoji…) is drawn as a picture instead.
 */
export function canWriteWithStandardFont(text) {
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.has(char)) continue;
    return false;
  }
  return true;
}

/** Keeps `rect` (fractions) on the page: it's moved, never resized, unless it's larger than the page. */
export function clampRect(rect) {
  const width = Math.min(rect.width, 1);
  const height = Math.min(rect.height, 1);
  return {
    left: Math.min(Math.max(rect.left, 0), 1 - width),
    top: Math.min(Math.max(rect.top, 0), 1 - height),
    width,
    height,
  };
}

/** "Lease.pdf" -> "Lease-signed.pdf" when anything was signed, "Lease-filled.pdf" otherwise. */
export function signedName(name, signed) {
  const stem = String(name ?? '').replace(/\.pdf$/i, '') || 'document';
  return `${stem}-${signed ? 'signed' : 'filled'}.pdf`;
}

/**
 * The smallest rectangle holding every pixel that isn't (nearly) transparent,
 * in RGBA `pixels` of `width` × `height`, or null if there are none.
 */
export function inkBounds(pixels, width, height, minAlpha = 16) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[(y * width + x) * 4 + 3] < minAlpha) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/**
 * Turns a photo or scan of a signature on paper into ink on a transparent
 * background, in place: light (paper) pixels become transparent, dark
 * (ink) pixels opaque, with a soft edge between so the strokes stay smooth.
 */
export function paperToInk(pixels, { paper = 0.78, ink = 0.45 } = {}) {
  for (let i = 0; i < pixels.length; i += 4) {
    const lightness = (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255;
    const opacity = Math.min(1, Math.max(0, (paper - lightness) / (paper - ink)));
    pixels[i + 3] = Math.round(pixels[i + 3] * opacity);
  }
  return pixels;
}
