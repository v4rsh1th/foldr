import { PDFDocument, StandardFonts, degrees } from '../../public/vendor/pdf-lib@1.17.1/pdf-lib.esm.min.js';
import { test, expect, addFiles, download, inspectPdf } from './fixtures.js';

test.afterEach(async ({ problems }) => {
  expect(problems).toEqual([]);
});

/** A 1200 × 400 PNG of large black text on white, drawn in the page. */
async function textPicture(page, lines) {
  const base64 = await page.evaluate((text) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 400;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#000';
    context.font = 'bold 72px Arial, sans-serif';
    text.forEach((line, index) => context.fillText(line, 60, 160 + index * 120));
    return canvas.toDataURL('image/png').split(',')[1];
  }, lines);
  return Buffer.from(base64, 'base64');
}

/**
 * Page 1 has real text; page 2 is a picture of text; page 3 is a picture of
 * text on a page turned with /Rotate 90, drawn sideways so it shows upright.
 */
async function scannedPdf(page) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const typed = doc.addPage([600, 200]);
  typed.drawText('This page already has real text on it.', { x: 30, y: 100, size: 16, font });
  const upright = await doc.embedPng(await textPicture(page, ['Meeting at noon', 'Room 42']));
  doc.addPage([600, 200]).drawImage(upright, { x: 0, y: 0, width: 600, height: 200 });
  const sideways = await doc.embedPng(await textPicture(page, ['Invoice paid', 'Thank you']));
  const turned = doc.addPage([200, 600]);
  turned.setRotation(degrees(90));
  turned.drawImage(sideways, { x: 200, y: 0, width: 600, height: 200, rotate: degrees(90) });
  return Buffer.from(await doc.save());
}

test.describe('make PDF searchable', () => {
  test('recognises text on scanned pages, including a rotated one, and leaves typed pages alone', async ({ page }) => {
    test.slow(); // The first run downloads and starts the text recogniser.
    await page.goto('/#/ocr-pdf');
    await expect(page.getByRole('heading', { level: 1, name: 'Make PDF Searchable' })).toBeVisible();
    const original = await scannedPdf(page);
    expect((await inspectPdf(new Uint8Array(original))).pages[1].text).toBe('');
    await page.locator('input[type=file]').first().setInputFiles([{ name: 'Scans.pdf', mimeType: 'application/pdf', buffer: original }]);
    await expect(page.getByText('3 pages', { exact: false }).first()).toBeVisible();

    await page.getByRole('button', { name: 'Make searchable' }).click();
    await expect(page.getByRole('heading', { name: 'Your PDF is searchable' })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText(/Text was recognised on 2 pages \(pages 2–3\)\. The other 1 page already had text/)).toBeVisible();

    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.name).toBe('Scans-searchable.pdf');
    const pdf = await inspectPdf(result.bytes);
    expect(pdf.pages.map((p) => p.rotation)).toEqual([0, 0, 90]);
    expect(pdf.pages[0].text).toBe('This page already has real text on it.');
    expect(pdf.pages[1].text).toMatch(/Meeting at noon/i);
    expect(pdf.pages[1].text).toMatch(/Room 42/i);
    expect(pdf.pages[2].text).toMatch(/Invoice paid/i);
    expect(pdf.pages[2].text).toMatch(/Thank you/i);
  });

  test('says when a PDF is already searchable', async ({ page }) => {
    await page.goto('/#/ocr-pdf');
    await addFiles(page, 'text-heavy.pdf');
    await page.getByRole('button', { name: 'Make searchable' }).click();
    await expect(page.locator('.alert__title', { hasText: 'This PDF is already searchable' })).toBeVisible();
    await page.getByRole('button', { name: 'Choose another PDF' }).click();
    await expect(page.getByRole('button', { name: /Select/ }).first()).toBeVisible();
  });

  test('refuses an encrypted PDF', async ({ page }) => {
    await page.goto('/#/ocr-pdf');
    await addFiles(page, 'encrypted.pdf');
    await expect(page.getByText(/encrypted or password-protected/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Make searchable' })).toBeHidden();
  });
});
