import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, StandardFonts, degrees } from '../../public/vendor/pdf-lib@1.17.1/pdf-lib.esm.min.js';
import { addTextLayers } from '../../public/js/operations/ocr.js';
import { fixture } from './helpers.js';

/**
 * A stand-in for Tesseract's output: a text-only page the size of the page
 * as displayed (at 2× scale, like a 144 ppi render) with `word` near the top
 * left, at 10% across and 10% down.
 */
async function textLayer(displayWidth, displayHeight, word) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([displayWidth * 2, displayHeight * 2]);
  page.drawText(word, { x: displayWidth * 0.2, y: displayHeight * 1.8, size: 24, font });
  return (await doc.save()).buffer;
}

/** Where each word is on the page as displayed, as fractions from the top left. */
async function wordPositions(bytes) {
  const task = getDocument({ data: bytes.slice(), verbosity: VerbosityLevel.ERRORS, isEvalSupported: false });
  const doc = await task.promise;
  try {
    const result = [];
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      for (const item of items.filter((entry) => entry.str.trim())) {
        const [left, top] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        result.push({ page: number, word: item.str, across: left / viewport.width, down: top / viewport.height });
      }
    }
    return result;
  } finally {
    await task.destroy();
  }
}

test('addTextLayers lines text up with each page as displayed, whatever its rotation and crop box', async () => {
  const doc = await PDFDocument.create();
  const rotations = [0, 90, 180, 270];
  const layers = [];
  for (const [index, rotation] of rotations.entries()) {
    const page = doc.addPage([600, 800]);
    page.setRotation(degrees(rotation));
    // The visible area is offset inside the media box.
    page.setCropBox(50, 100, 400, 500);
    const turned = rotation % 180 !== 0;
    layers.push({ pageIndex: index, bytes: await textLayer(turned ? 500 : 400, turned ? 400 : 500, `word${rotation}`) });
  }
  const loaded = await PDFDocument.load(await doc.save());
  const progress = [];
  const { bytes, pageCount } = await addTextLayers(loaded, layers, { onProgress: (info) => progress.push(info.phase) });
  assert.equal(pageCount, 4);
  assert.ok(progress.includes('write') && progress.includes('verify'));

  const words = await wordPositions(bytes);
  assert.deepEqual(words.map((entry) => entry.word), ['word0', 'word90', 'word180', 'word270']);
  for (const entry of words) {
    assert.ok(Math.abs(entry.across - 0.1) < 0.01, `${entry.word} across ${entry.across}`);
    assert.ok(Math.abs(entry.down - 0.1) < 0.01, `${entry.word} down ${entry.down}`);
  }
});

test('addTextLayers keeps the rest of the document: other pages, their text and the page count', async () => {
  const original = await fixture('letter-3.pdf');
  const doc = await PDFDocument.load(original);
  const { bytes } = await addTextLayers(doc, [{ pageIndex: 1, bytes: await textLayer(612, 792, 'recognised') }]);
  const words = await wordPositions(bytes);
  const pageTwo = words.filter((entry) => entry.page === 2).map((entry) => entry.word).join(' ');
  assert.match(pageTwo, /Alpha/);
  assert.match(pageTwo, /recognised/);
  assert.ok(!words.some((entry) => entry.page !== 2 && entry.word === 'recognised'));
  assert.equal(words.filter((entry) => entry.page === 1).length > 0, true);
});

test('addTextLayers refuses a text layer that isn’t a PDF', async () => {
  const doc = await PDFDocument.load(await fixture('letter-3.pdf'));
  await assert.rejects(
    addTextLayers(doc, [{ pageIndex: 0, bytes: new TextEncoder().encode('nope').buffer }]),
    { code: 'invalid-text-layer' },
  );
});
