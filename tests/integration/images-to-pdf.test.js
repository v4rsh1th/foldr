import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { deflateSync, crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PDFDocument, PDFName, PDFRawStream } from '../../public/vendor/pdf-lib@1.17.1/pdf-lib.esm.min.js';
import { buildImagesDocument } from '../../public/js/operations/images-to-pdf.js';
import { readWithPdfjs } from './helpers.js';

const imageDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'images');
const toBuffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

/** An 8-bit RGBA PNG of one colour. */
function png(width, height, [r, g, b, a]) {
  const row = Buffer.alloc(width * 4 + 1);
  for (let x = 0; x < width; x += 1) row.set([r, g, b, a], 1 + x * 4);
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
  header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function imageStreams(doc) {
  const streams = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) streams.push(object);
  }
  return streams;
}

test('buildImagesDocument: one page per picture, in order, JPEG copied byte for byte', async () => {
  const jpeg = await readFile(path.join(imageDir, 'photo-16x12.jpg'));
  const progress = [];
  const { bytes, pageCount } = await buildImagesDocument([
    { kind: 'jpeg', bytes: toBuffer(jpeg), name: 'photo.jpg' },
    { kind: 'png', bytes: toBuffer(png(30, 60, [255, 0, 0, 128])), name: 'red.png' },
  ], { pageSize: 'a4', margin: 'small', title: 'Holiday', onProgress: (info) => progress.push(info.phase) });
  assert.equal(pageCount, 2);
  assert.ok(progress.includes('write') && progress.includes('verify'));

  const { pages, info } = await readWithPdfjs(bytes);
  assert.deepEqual(pages.map((page) => [page.width, page.height]), [[842, 595], [595, 842]], 'landscape photo, portrait PNG');
  assert.equal(info.Title, 'Holiday');
  assert.equal(info.Creator, 'Foldr Images to PDF');

  const doc = await PDFDocument.load(bytes);
  const streams = imageStreams(doc);
  const dct = streams.find((stream) => stream.dict.get(PDFName.of('Filter')) === PDFName.of('DCTDecode'));
  assert.ok(dct, 'the JPEG is embedded as DCT data');
  assert.ok(Buffer.from(dct.contents).equals(jpeg), 'the JPEG data is unchanged');
  assert.ok(streams.some((stream) => stream.dict.get(PDFName.of('SMask'))), 'PNG transparency is kept');
});

test('buildImagesDocument: "same as the image" gives each page its picture size', async () => {
  const { bytes } = await buildImagesDocument([
    { kind: 'png', bytes: toBuffer(png(96, 192, [0, 0, 255, 255])) },
    { kind: 'png', bytes: toBuffer(png(4000, 1000, [0, 255, 0, 255])) },
  ]);
  const { pages } = await readWithPdfjs(bytes);
  assert.deepEqual([pages[0].width, pages[0].height], [72, 144], '96 ppi');
  assert.equal(pages[1].width, 842, 'wide picture shrunk to landscape A4');
  assert.ok(Math.abs(pages[1].height - 841.89 / 4) <= 1);
});

test('buildImagesDocument: refuses no images and damaged ones, naming the file', async () => {
  await assert.rejects(buildImagesDocument([]), { code: 'no-pages' });
  await assert.rejects(
    buildImagesDocument([{ kind: 'png', bytes: toBuffer(Buffer.from('not a png at all')), name: 'broken.png' }]),
    (error) => error.code === 'invalid-image' && error.message.includes('“broken.png”'),
  );
});
