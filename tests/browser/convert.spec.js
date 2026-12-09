import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect, addFiles, download, fixtureDir, inspectPdf, png } from './fixtures.js';
import { readJpegInfo } from '../../public/js/core/image-pdf.js';

test.afterEach(async ({ problems }) => {
  expect(problems).toEqual([]);
});

const imagePath = (name) => path.join(fixtureDir, '..', 'images', name);
const pngSize = (bytes) => {
  const view = Buffer.from(bytes);
  return [view.readUInt32BE(16), view.readUInt32BE(20)];
};

test.describe('images to PDF', () => {
  test('puts pictures on A4 pages in the chosen order, converting HEIC', async ({ page }) => {
    await page.goto('/#/images-to-pdf');
    await expect(page.getByRole('heading', { level: 1, name: 'Images to PDF' })).toBeVisible();
    const jpeg = await readFile(imagePath('photo-16x12.jpg'));
    await page.locator('input[type=file]').first().setInputFiles([
      { name: 'tall.png', mimeType: 'image/png', buffer: png(300, 600, (x) => [x % 256, 80, 160]) },
      { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: jpeg },
      { name: 'desk.heic', mimeType: 'image/heic', buffer: await readFile(imagePath('desk-600x680.heic')) },
    ]);
    const list = page.getByRole('list', { name: 'Selected images, in page order' });
    await expect(list.getByRole('listitem')).toHaveCount(3);
    // Margins only apply to fixed page sizes.
    await expect(page.getByLabel('Margin')).toBeHidden();
    await page.getByLabel('Page size').selectOption('a4');
    await page.getByLabel('Margin').selectOption('small');

    // Move the PNG to the end: photo, HEIC, PNG.
    await list.getByRole('button', { name: 'Move down' }).first().click();
    await list.getByRole('button', { name: 'Move down' }).nth(1).click();
    await expect(list.getByRole('listitem').last()).toContainText('tall.png');

    await page.getByRole('button', { name: 'Convert to PDF' }).click();
    await expect(page.getByRole('heading', { name: 'Your PDF is ready' })).toBeVisible();
    await expect(page.getByText(/1 image was converted to high-quality JPEG or PNG first/)).toBeVisible();
    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.name).toBe('images.pdf');
    const pdf = await inspectPdf(result.bytes);
    // Landscape photo, portrait HEIC (600 × 680) and portrait PNG.
    expect(pdf.pages.map((p) => [p.width, p.height])).toEqual([[842, 595], [595, 842], [595, 842]]);
    // The upright JPEG went in byte for byte.
    expect(Buffer.from(result.bytes).includes(jpeg.subarray(2, 200))).toBe(true);
  });

  test('makes a PDF per image, each the size of its picture', async ({ page }) => {
    await page.goto('/#/images-to-pdf');
    await page.locator('input[type=file]').first().setInputFiles([
      { name: 'a.png', mimeType: 'image/png', buffer: png(96, 192, () => [0, 0, 255]) },
      { name: 'b.png', mimeType: 'image/png', buffer: png(192, 96, () => [255, 0, 0]) },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') },
    ]);
    await expect(page.getByText(/so the other files were skipped/)).toBeVisible();
    await page.getByText('Make a separate PDF for each image').click();
    await page.getByRole('button', { name: 'Convert to 2 PDFs' }).click();
    await expect(page.getByRole('heading', { name: '2 PDFs ready' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'File name for output 1' })).toHaveValue('a');
    const second = await download(page, page.getByRole('button', { name: 'Download', exact: true }).nth(1));
    expect(second.name).toBe('b.pdf');
    const pdf = await inspectPdf(second.bytes);
    expect(pdf.pages.map((p) => [p.width, p.height])).toEqual([[144, 72]]);
  });
});

test.describe('PDF to images', () => {
  test('saves chosen pages as PNGs in a ZIP, with each page’s own rotation', async ({ page }) => {
    await page.goto('/#/pdf-to-images');
    await expect(page.getByRole('heading', { level: 1, name: 'PDF to Images' })).toBeVisible();
    await addFiles(page, 'rotated-4.pdf');
    await expect(page.getByText('4 pages', { exact: true })).toBeVisible();
    await page.getByText('PNG', { exact: true }).click();
    await page.getByLabel('Resolution').selectOption('72');
    await page.getByText('Choose pages').click();
    const pages = page.getByLabel('Pages to convert');
    await pages.fill('1, 9');
    await expect(page.getByText('Page 9 doesn’t exist. This document has 4 pages.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Convert to images' })).toBeDisabled();
    await pages.fill('1, 3');
    await expect(page.getByText('Creates 2 PNG images, one per page.')).toBeVisible();

    await page.getByRole('button', { name: 'Convert to images' }).click();
    await expect(page.getByRole('heading', { name: '2 images ready' })).toBeVisible();
    await expect(page.getByText(/Page 3 · 841 × 595 px/)).toBeVisible();
    const first = await download(page, page.getByRole('button', { name: 'Download', exact: true }).first());
    expect(first.name).toBe('rotated-4-page-1.png');
    expect(pngSize(first.bytes)).toEqual([612, 792]);

    const zip = await download(page, page.getByRole('button', { name: /Download all as ZIP/ }));
    expect(zip.name).toBe('rotated-4-images.zip');
    const text = Buffer.from(zip.bytes).toString('latin1');
    expect(text).toContain('rotated-4-page-1.png');
    expect(text).toContain('rotated-4-page-3.png');
  });

  test('saves a whole document as JPGs at 150 ppi', async ({ page }) => {
    await page.goto('/#/pdf-to-images');
    await addFiles(page, 'letter-3.pdf');
    await expect(page.getByText('Creates 3 JPG images, one per page.')).toBeVisible();
    await page.getByRole('button', { name: 'Convert to images' }).click();
    await expect(page.getByRole('heading', { name: '3 images ready' })).toBeVisible();
    const result = await download(page, page.getByRole('button', { name: 'Download', exact: true }).nth(1));
    expect(result.name).toBe('letter-3-page-2.jpg');
    const info = readJpegInfo(result.bytes);
    expect([info.width, info.height]).toEqual([1275, 1650]);
  });

  test('refuses an encrypted PDF', async ({ page }) => {
    await page.goto('/#/pdf-to-images');
    await addFiles(page, 'encrypted.pdf');
    await expect(page.getByText(/encrypted or password-protected/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Convert to images' })).toBeHidden();
  });
});

test('the home screen offers the converters for pictures and PDFs', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles([{ name: 'pic.png', mimeType: 'image/png', buffer: png(10, 10, () => [0, 0, 0]) }]);
  const chooser = page.locator('section.panel');
  await chooser.getByRole('link', { name: /Images to PDF/ }).click();
  await expect(page.getByRole('list', { name: 'Selected images, in page order' })).toContainText('pic.png');

  await page.goto('/');
  await addFiles(page, 'letter-3.pdf');
  await chooser.getByRole('link', { name: /PDF to Images/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'PDF to Images' })).toBeVisible();
  await expect(page.getByText('letter-3.pdf')).toBeVisible();
});
