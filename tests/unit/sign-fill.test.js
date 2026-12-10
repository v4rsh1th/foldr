import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  displaySize, displayToPdf, placeOnPage, pdfRectToDisplay, canWriteWithStandardFont, clampRect, signedName, inkBounds, paperToInk,
} from '../../public/js/core/sign-fill.js';

const box = { x: 10, y: 20, width: 600, height: 800 };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);

test('displaySize swaps width and height on turned pages', () => {
  assert.deepEqual(displaySize(box, 0), { width: 600, height: 800 });
  assert.deepEqual(displaySize(box, 90), { width: 800, height: 600 });
  assert.deepEqual(displaySize(box, 180), { width: 600, height: 800 });
  assert.deepEqual(displaySize(box, 270), { width: 800, height: 600 });
});

test('displayToPdf maps the displayed bottom-left corner onto the crop box', () => {
  // The displayed bottom-left is a different corner of the unrotated box at each rotation.
  assert.deepEqual(displayToPdf(box, 0, 0, 0), { x: 10, y: 20 });
  assert.deepEqual(displayToPdf(box, 90, 0, 0), { x: 610, y: 20 });
  assert.deepEqual(displayToPdf(box, 180, 0, 0), { x: 610, y: 820 });
  assert.deepEqual(displayToPdf(box, 270, 0, 0), { x: 10, y: 820 });
});

test('a widget rectangle shown on the page and placed back lands where it started', () => {
  const widget = { x: 110, y: 220, width: 200, height: 30 };
  for (const rotation of [0, 90, 180, 270]) {
    const shown = pdfRectToDisplay(box, rotation, widget);
    const placed = placeOnPage(box, rotation, shown);
    // Placement is the displayed bottom-left corner; unrotating it gives one of the widget's corners.
    const corners = [[110, 220], [310, 220], [110, 250], [310, 250]];
    assert.ok(corners.some(([x, y]) => Math.abs(x - placed.x) < 1e-9 && Math.abs(y - placed.y) < 1e-9), `rotation ${rotation}: ${placed.x},${placed.y}`);
    assert.equal(placed.rotate, rotation);
    const turned = rotation % 180 !== 0;
    near(placed.width, turned ? 30 : 200);
    near(placed.height, turned ? 200 : 30);
  }
});

test('pdfRectToDisplay on an upright page measures from the top left', () => {
  const shown = pdfRectToDisplay(box, 0, { x: 70, y: 720, width: 300, height: 40 });
  near(shown.left, 60 / 600);
  near(shown.top, 60 / 800);
  near(shown.width, 0.5);
  near(shown.height, 0.05);
  assert.throws(() => pdfRectToDisplay(box, 45, { x: 0, y: 0, width: 1, height: 1 }), RangeError);
});

test('canWriteWithStandardFont accepts Latin-1 and Windows extras, and nothing else', () => {
  assert.equal(canWriteWithStandardFont('Zoë Brontë, café — 5 €'), true);
  assert.equal(canWriteWithStandardFont(''), true);
  assert.equal(canWriteWithStandardFont('Ελένη'), false);
  assert.equal(canWriteWithStandardFont('名前'), false);
  assert.equal(canWriteWithStandardFont('ok ✓'), false);
  assert.equal(canWriteWithStandardFont('line\nbreak'), false);
});

test('clampRect keeps a rectangle on the page', () => {
  assert.deepEqual(clampRect({ left: -0.1, top: 0.95, width: 0.3, height: 0.1 }), { left: 0, top: 0.9, width: 0.3, height: 0.1 });
  assert.deepEqual(clampRect({ left: 0.5, top: 0.5, width: 2, height: 0.2 }), { left: 0, top: 0.5, width: 1, height: 0.2 });
});

test('signedName says whether the document was signed or only filled in', () => {
  assert.equal(signedName('Lease.pdf', true), 'Lease-signed.pdf');
  assert.equal(signedName('Form.PDF', false), 'Form-filled.pdf');
  assert.equal(signedName('', false), 'document-filled.pdf');
});

test('inkBounds finds the inked area, and null on a blank canvas', () => {
  const width = 5;
  const height = 4;
  const pixels = new Uint8ClampedArray(width * height * 4);
  assert.equal(inkBounds(pixels, width, height), null);
  pixels[(1 * width + 2) * 4 + 3] = 255;
  pixels[(2 * width + 3) * 4 + 3] = 255;
  pixels[(3 * width + 0) * 4 + 3] = 8; // too faint to count
  assert.deepEqual(inkBounds(pixels, width, height), { x: 2, y: 1, width: 2, height: 2 });
});

test('paperToInk makes paper transparent and keeps ink', () => {
  const pixels = new Uint8ClampedArray([
    250, 250, 245, 255, // paper
    20, 30, 120, 255, // blue ink
    150, 150, 150, 255, // the soft edge between
  ]);
  paperToInk(pixels);
  assert.equal(pixels[3], 0);
  assert.equal(pixels[7], 255);
  assert.ok(pixels[11] > 0 && pixels[11] < 255);
  assert.deepEqual([...pixels.slice(4, 7)], [20, 30, 120], 'colour is kept');
});
