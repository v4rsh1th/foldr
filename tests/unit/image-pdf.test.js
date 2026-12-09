import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  canEmbedJpegAsIs, imagesPdfName, isPdfImage, layoutImagePage, pageImageName, readJpegInfo, renderSize,
} from '../../public/js/core/image-pdf.js';
import { orientationOnlyExif } from '../../public/js/core/image-metadata.js';

const imageDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'images');
const close = (a, b) => Math.abs(a - b) < 1e-6;

/** The JPEG with an EXIF APP1 segment holding `orientation`, inserted after SOI. */
function withOrientation(jpeg, orientation) {
  const tiff = orientationOnlyExif(orientation);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(tiff)]);
  const header = Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]);
  return new Uint8Array(Buffer.concat([jpeg.subarray(0, 2), header, payload, jpeg.subarray(2)]));
}

test('isPdfImage: photos and pictures yes, SVG and TIFF no', () => {
  for (const name of ['a.jpg', 'b.PNG', 'c.heic', 'd.webp', 'e.gif', 'f.bmp', 'g.avif']) assert.ok(isPdfImage({ name }), name);
  assert.ok(isPdfImage({ name: 'photo', type: 'image/jpeg' }));
  for (const name of ['logo.svg', 'scan.tif', 'scan.tiff', 'notes.txt', 'doc.pdf']) assert.ok(!isPdfImage({ name }), name);
});

test('layoutImagePage: "same as the image" keeps small pictures at 96 ppi and shrinks large ones to A4', () => {
  const small = layoutImagePage(96, 48);
  assert.ok(close(small.pageWidth, 72) && close(small.pageHeight, 36));
  assert.deepEqual([small.x, small.y], [0, 0]);
  assert.ok(close(small.width, small.pageWidth) && close(small.height, small.pageHeight));

  const photo = layoutImagePage(4032, 3024);
  assert.ok(close(photo.pageWidth / photo.pageHeight, 4032 / 3024), 'keeps the shape');
  assert.ok(close(photo.pageHeight, 595.28) && photo.pageWidth <= 841.89, 'fits landscape A4');

  const tall = layoutImagePage(1000, 5000);
  assert.ok(close(tall.pageHeight, 841.89) && tall.pageWidth < 595.28);
});

test('layoutImagePage: A4 and Letter centre the whole picture inside the margins, turning for landscape', () => {
  const portrait = layoutImagePage(1000, 1000, { pageSize: 'a4', margin: 'large' });
  assert.deepEqual([portrait.pageWidth, portrait.pageHeight], [595.28, 841.89]);
  assert.ok(close(portrait.width, 595.28 - 72) && close(portrait.x, 36));
  assert.ok(close(portrait.y, (841.89 - portrait.height) / 2));

  const landscape = layoutImagePage(3000, 2000, { pageSize: 'letter' });
  assert.deepEqual([landscape.pageWidth, landscape.pageHeight], [792, 612]);
  assert.ok(close(landscape.width, 792) && close(landscape.height, 528), 'no margin: fills the width');

  // Tiny pictures are scaled up to fill the page.
  const icon = layoutImagePage(40, 10, { pageSize: 'a4', margin: 'small' });
  assert.ok(close(icon.width, 841.89 - 36) && close(icon.height, (841.89 - 36) / 4));

  assert.throws(() => layoutImagePage(10, 10, { pageSize: 'tabloid' }), RangeError);
  assert.throws(() => layoutImagePage(10, 10, { pageSize: 'a4', margin: 'huge' }), RangeError);
  assert.throws(() => layoutImagePage(0, 10), RangeError);
});

test('readJpegInfo reads size, components and EXIF orientation', async () => {
  const jpeg = await readFile(path.join(imageDir, 'photo-16x12.jpg'));
  const info = readJpegInfo(new Uint8Array(jpeg));
  assert.deepEqual(info, { bitsPerComponent: 8, width: 16, height: 12, components: 3, orientation: 1 });
  assert.ok(canEmbedJpegAsIs(info));

  const rotated = readJpegInfo(withOrientation(jpeg, 6));
  assert.equal(rotated.orientation, 6);
  assert.equal(rotated.width, 16);
  assert.ok(!canEmbedJpegAsIs(rotated), 'rotated photos are redrawn upright');
  assert.ok(!canEmbedJpegAsIs({ ...info, components: 4 }), 'CMYK is redrawn');
  assert.ok(!canEmbedJpegAsIs({ ...info, bitsPerComponent: 12 }));
  assert.ok(canEmbedJpegAsIs({ ...info, components: 1 }), 'greyscale is fine');

  assert.equal(readJpegInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null, 'a PNG');
  assert.equal(readJpegInfo(new Uint8Array(jpeg.subarray(0, 40))), null, 'cut off before the frame header');
  assert.ok(!canEmbedJpegAsIs(null));
});

test('renderSize: ppi scale, capped to what a canvas can hold', () => {
  const a4 = renderSize(595.28, 841.89, 150);
  assert.ok(close(a4.scale, 150 / 72));
  assert.deepEqual([a4.width, a4.height, a4.capped], [1240, 1753, false]);

  const poster = renderSize(2384, 3370, 300); // A0
  assert.ok(poster.capped);
  assert.ok(poster.width * poster.height <= 16_777_216);
  assert.ok(close(poster.width / poster.height, 2384 / 3370) || Math.abs(poster.width / poster.height - 2384 / 3370) < 0.001);

  const banner = renderSize(20000, 100, 72);
  assert.ok(banner.capped && banner.width <= 16_384);
});

test('names for results', () => {
  assert.equal(imagesPdfName(['Holiday.heic']), 'Holiday.pdf');
  assert.equal(imagesPdfName(['a.jpg', 'b.jpg']), 'images.pdf');
  assert.equal(imagesPdfName(['.png']), 'image.pdf');
  assert.equal(pageImageName('Report.pdf', 7, 120, '.png'), 'Report-page-007.png');
  assert.equal(pageImageName('Report.PDF', 1, 1, '.jpg'), 'Report-page-1.jpg');
  assert.equal(pageImageName('a/b:c.pdf', 2, 12, '.jpg'), 'a-b-c-page-02.jpg');
});
