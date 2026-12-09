import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describePages, pageNeedsText, searchableName, textLayerMatrix } from '../../public/js/core/ocr-pdf.js';

const apply = ([a, b, c, d, e, f], [u, v]) => [a * u + c * v + e, b * u + d * v + f];

test('pageNeedsText: pages with almost no text are scans', () => {
  assert.ok(pageNeedsText([]));
  assert.ok(pageNeedsText([{ str: '  12 ' }, { str: 'Page' }]), 'a page number is not enough');
  assert.ok(!pageNeedsText([{ str: 'The quick brown fox jumps' }]));
  assert.ok(!pageNeedsText([{ str: 'The quick brown ' }, { str: 'fox jumps' }]));
});

test('textLayerMatrix maps the corners of the upright layer to the right corners of the page', () => {
  // A 400 × 500 crop box at (50, 100); the layer is 2× the displayed size.
  const box = { x: 50, y: 100, width: 400, height: 500 };
  const cases = {
    // rotation: page points for the layer's bottom-left and top-left corners as displayed
    0: { size: [800, 1000], bottomLeft: [50, 100], topLeft: [50, 600] },
    90: { size: [1000, 800], bottomLeft: [450, 100], topLeft: [50, 100] },
    180: { size: [800, 1000], bottomLeft: [450, 600], topLeft: [450, 100] },
    270: { size: [1000, 800], bottomLeft: [50, 600], topLeft: [450, 600] },
  };
  for (const [rotation, { size: [w, h], bottomLeft, topLeft }] of Object.entries(cases)) {
    const matrix = textLayerMatrix(box, Number(rotation), w, h);
    assert.deepEqual(apply(matrix, [0, 0]), bottomLeft, `${rotation}: bottom left`);
    assert.deepEqual(apply(matrix, [0, h]), topLeft, `${rotation}: top left`);
    // The layer covers exactly the crop box.
    const corners = [[0, 0], [w, 0], [0, h], [w, h]].map((point) => apply(matrix, point));
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [50, 450, 100, 600], `${rotation}: covers the box`);
  }
  assert.throws(() => textLayerMatrix(box, 45, 1, 1), RangeError);
});

test('names and page lists', () => {
  assert.equal(searchableName('Contract.PDF'), 'Contract-searchable.pdf');
  assert.equal(searchableName(''), 'document-searchable.pdf');
  assert.equal(describePages([3]), 'page 4');
  assert.equal(describePages([0, 1, 2, 4]), 'pages 1–3 and 5');
  assert.equal(describePages([0, 2, 4, 5]), 'pages 1, 3 and 5–6');
});
