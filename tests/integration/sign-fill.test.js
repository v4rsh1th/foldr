import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import { getDocument, OPS, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, PDFName, PDFString, StandardFonts, degrees } from '../../public/vendor/pdf-lib@1.17.1/pdf-lib.esm.min.js';
import { readForm, signAndFill } from '../../public/js/operations/sign-fill.js';
import { pdfRectToDisplay } from '../../public/js/core/sign-fill.js';
import { fixture } from './helpers.js';

/** A small opaque PNG. */
function png(width = 40, height = 20) {
  const row = Buffer.alloc(width * 3 + 1);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** Page 1: a form. Page 2: blank, turned with /Rotate 90. */
async function formPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const first = doc.addPage([600, 800]);
  first.drawText('Application', { x: 50, y: 750, size: 20, font });
  const second = doc.addPage([600, 800]);
  second.setRotation(degrees(90));
  const form = doc.getForm();
  const name = form.createTextField('applicant.name');
  name.acroField.dict.set(PDFName.of('TU'), PDFString.of('Full name'));
  name.addToPage(first, { x: 50, y: 650, width: 300, height: 24 });
  const agree = form.createCheckBox('agree');
  agree.addToPage(first, { x: 50, y: 600, width: 16, height: 16 });
  const size = form.createRadioGroup('size');
  ['S', 'M', 'L'].forEach((option, index) => size.addOptionToPage(option, first, { x: 50 + index * 40, y: 550, width: 16, height: 16 }));
  const country = form.createDropdown('country');
  country.addOptions(['France', 'Japan', 'Peru']);
  country.addToPage(first, { x: 50, y: 500, width: 200, height: 24 });
  const locked = form.createTextField('reference');
  locked.setText('REF-1');
  locked.enableReadOnly();
  locked.addToPage(first, { x: 300, y: 500, width: 100, height: 24 });
  return doc.save();
}

/** Text runs and images on each page as displayed, as fractions from the top left. */
async function readBack(bytes) {
  const task = getDocument({ data: bytes.slice(), verbosity: VerbosityLevel.ERRORS, isEvalSupported: false });
  const doc = await task.promise;
  try {
    const pages = [];
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const toDisplay = ([x, y]) => {
        const [left, top] = viewport.convertToViewportPoint(x, y);
        return [left / viewport.width, top / viewport.height];
      };
      const { items } = await page.getTextContent();
      const text = items.filter((item) => item.str.trim()).map((item) => {
        const [across, down] = toDisplay([item.transform[4], item.transform[5]]);
        return { str: item.str, across, down };
      });
      // Follow the graphics state to find where each image is drawn.
      const { fnArray, argsArray } = await page.getOperatorList();
      const multiply = ([a, b, c, d, e, f], [g, h, i, j, k, l]) => [
        g * a + h * c, g * b + h * d, i * a + j * c, i * b + j * d, k * a + l * c + e, k * b + l * d + f,
      ];
      let ctm = [1, 0, 0, 1, 0, 0];
      const stack = [];
      const images = [];
      fnArray.forEach((fn, index) => {
        if (fn === OPS.save) stack.push(ctm);
        else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
        else if (fn === OPS.transform) ctm = multiply(ctm, argsArray[index]);
        else if (fn === OPS.paintImageXObject) {
          const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => toDisplay([ctm[0] * u + ctm[2] * v + ctm[4], ctm[1] * u + ctm[3] * v + ctm[5]]));
          const xs = corners.map(([x]) => x);
          const ys = corners.map(([, y]) => y);
          // Which displayed corner the image's own bottom-left lands on tells whether it's upright.
          images.push({ left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys), origin: corners[0] });
        }
      });
      pages.push({ text, images });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.005, `${label}: ${actual} vs ${expected}`);

test('readForm lists fillable fields with labels, values and where they show', async () => {
  const doc = await PDFDocument.load(await formPdf());
  const { pages, fields, xfaOnly } = readForm(doc);
  assert.equal(xfaOnly, false);
  assert.deepEqual(pages.map((page) => page.rotation), [0, 90]);
  const byName = Object.fromEntries(fields.map((field) => [field.name, field]));
  assert.deepEqual(Object.keys(byName).sort(), ['agree', 'applicant.name', 'country', 'reference', 'size']);
  assert.equal(byName['applicant.name'].label, 'Full name', 'the tooltip is the label');
  assert.equal(byName.country.label, 'country');
  assert.equal(byName.agree.value, false);
  assert.deepEqual(byName.country.options, ['France', 'Japan', 'Peru']);
  assert.deepEqual(byName.size.widgets.map((widget) => widget.option), ['S', 'M', 'L']);
  assert.equal(byName.reference.readOnly, true);
  assert.equal(byName.reference.value, 'REF-1');
  const [widget] = byName['applicant.name'].widgets;
  assert.equal(widget.pageIndex, 0);
  const rect = pdfRectToDisplay(pages[0].box, 0, widget.rect);
  near(rect.left, 50 / 600, 'left');
  near(rect.top, (800 - 674) / 800, 'top');
});

test('a PDF without a form has no fields, and reading it doesn’t add one', async () => {
  const doc = await PDFDocument.load(await fixture('letter-3.pdf'));
  assert.deepEqual(readForm(doc).fields, []);
  assert.equal(doc.catalog.lookup(PDFName.of('AcroForm')), undefined);
});

test('signAndFill fills fields and keeps them editable', async () => {
  const doc = await PDFDocument.load(await formPdf());
  const { bytes } = await signAndFill(doc, {
    values: [
      { name: 'applicant.name', value: 'Ada Lovelace' },
      { name: 'agree', value: true },
      { name: 'size', value: 'M' },
      { name: 'country', value: 'Japan' },
    ],
  });
  const form = (await PDFDocument.load(bytes)).getForm();
  assert.equal(form.getTextField('applicant.name').getText(), 'Ada Lovelace');
  assert.equal(form.getCheckBox('agree').isChecked(), true);
  assert.equal(form.getRadioGroup('size').getSelected(), 'M');
  assert.deepEqual(form.getDropdown('country').getSelected(), ['Japan']);
});

test('signAndFill can lock the form: fields become page content', async () => {
  const doc = await PDFDocument.load(await formPdf());
  const { bytes } = await signAndFill(doc, { values: [{ name: 'applicant.name', value: 'Ada Lovelace' }], flatten: true });
  const reloaded = await PDFDocument.load(bytes);
  assert.equal(reloaded.getForm().getFields().length, 0);
  const [first] = await readBack(bytes);
  assert.ok(first.text.some((item) => item.str.includes('Ada Lovelace')));
});

test('signAndFill refuses text a form field can’t hold, naming the field', async () => {
  const doc = await PDFDocument.load(await formPdf());
  await assert.rejects(
    signAndFill(doc, { values: [{ name: 'applicant.name', value: 'Ελένη' }] }),
    (error) => error.code === 'unsupported-text' && error.message.includes('applicant.name'),
  );
});

test('signAndFill draws signatures and text upright where they were placed, on a rotated page too', async () => {
  const doc = await PDFDocument.load(await formPdf());
  const signature = { left: 0.5, top: 0.6, width: 0.3, height: 0.1 };
  const label = { left: 0.1, top: 0.2, width: 0.4, height: 0.05 };
  const { bytes } = await signAndFill(doc, {
    images: { sig: png() },
    items: [
      { type: 'image', imageId: 'sig', pageIndex: 0, rect: signature },
      { type: 'image', imageId: 'sig', pageIndex: 1, rect: signature },
      { type: 'text', text: 'Signed in Paris', pageIndex: 1, rect: label },
    ],
  });
  const pages = await readBack(bytes);
  for (const [index, page] of pages.entries()) {
    assert.equal(page.images.length, 1, `page ${index + 1}`);
    const [image] = page.images;
    near(image.left, signature.left, `page ${index + 1} left`);
    near(image.top, signature.top, `page ${index + 1} top`);
    near(image.right, signature.left + signature.width, `page ${index + 1} right`);
    near(image.bottom, signature.top + signature.height, `page ${index + 1} bottom`);
    // Upright: the image's own bottom-left is the displayed bottom-left.
    near(image.origin[0], signature.left, `page ${index + 1} upright x`);
    near(image.origin[1], signature.top + signature.height, `page ${index + 1} upright y`);
  }
  const text = pages[1].text.find((item) => item.str === 'Signed in Paris');
  assert.ok(text, 'the text is on the rotated page');
  near(text.across, label.left, 'text left');
  // The baseline sits inside the line box, just above its bottom.
  assert.ok(text.down > label.top + label.height * 0.6 && text.down < label.top + label.height, `text baseline ${text.down}`);
});
