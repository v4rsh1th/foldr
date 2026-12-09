// Decisions for Make PDF Searchable that don't need a browser: which pages
// need their text recognised, and where the recognised text goes.

// A page with fewer characters of text than this is treated as a scan.
// Scans often carry a few stray characters (a page number, a stamp), so
// this matches the test To Markdown uses.
export const MIN_TEXT_CHARS = 20;

/** True when a page's text items (from PDF.js getTextContent) hold too little text to search. */
export function pageNeedsText(items) {
  const chars = items.reduce((sum, item) => sum + (item.str?.trim().length ?? 0), 0);
  return chars < MIN_TEXT_CHARS;
}

/**
 * The transformation matrix [a, b, c, d, e, f] that lays a text layer of
 * `layerWidth` × `layerHeight` units over a page, so that it lines up with
 * the page as it's displayed.
 *
 * The text layer was recognised from the page drawn upright, that is with
 * its /Rotate applied, so it is mapped back through that rotation into the
 * page's own coordinates. `box` is the visible area (the crop box) as
 * { x, y, width, height } in the page's unrotated coordinates; `rotation` is
 * 0, 90, 180 or 270 degrees clockwise.
 */
export function textLayerMatrix(box, rotation, layerWidth, layerHeight) {
  const { x, y, width, height } = box;
  const turned = rotation === 90 || rotation === 270;
  // Units of the layer per unit of the page, across and up as displayed.
  const across = (turned ? height : width) / layerWidth;
  const up = (turned ? width : height) / layerHeight;
  switch (rotation) {
    case 0: return [across, 0, 0, up, x, y];
    // Shown turned clockwise: across the display is up the page, and up the
    // display runs from the page's right edge to its left.
    case 90: return [0, across, -up, 0, x + width, y];
    case 180: return [-across, 0, 0, -up, x + width, y + height];
    case 270: return [0, -across, up, 0, x, y + height];
    default: throw new RangeError(`Rotation must be a multiple of 90 degrees, not ${rotation}`);
  }
}

/** "Contract.pdf" -> "Contract-searchable.pdf" (before sanitising). */
export function searchableName(name) {
  const stem = String(name ?? '').replace(/\.pdf$/i, '') || 'document';
  return `${stem}-searchable.pdf`;
}

/** 0-based page indexes, in order, for people: [0, 1, 2, 4] -> "pages 1–3 and 5". */
export function describePages(indexes) {
  const runs = [];
  for (const index of indexes) {
    const last = runs.at(-1);
    if (last && index === last[1] + 1) last[1] = index;
    else runs.push([index, index]);
  }
  const parts = runs.map(([start, end]) => (start === end ? `${start + 1}` : `${start + 1}–${end + 1}`));
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return `${indexes.length === 1 ? 'page' : 'pages'} ${text}`;
}
