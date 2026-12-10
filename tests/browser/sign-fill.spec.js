import { PDFDocument, PDFName, StandardFonts } from '../../public/vendor/pdf-lib@1.17.1/pdf-lib.esm.min.js';
import { test, expect, addFiles, download, inspectPdf } from './fixtures.js';

test.afterEach(async ({ problems }) => {
  expect(problems).toEqual([]);
});

async function formPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText('Volunteer application', { x: 60, y: 720, size: 22, font });
  const form = doc.getForm();
  form.createTextField('name').addToPage(page, { x: 160, y: 660, width: 300, height: 22 });
  const day = form.createDropdown('day');
  day.addOptions(['Saturday', 'Sunday']);
  day.addToPage(page, { x: 160, y: 560, width: 150, height: 22 });
  const size = form.createRadioGroup('size');
  ['S', 'M', 'L'].forEach((option, index) => size.addOptionToPage(option, page, { x: 160 + index * 50, y: 514, width: 14, height: 14 }));
  form.createCheckBox('agree').addToPage(page, { x: 330, y: 465, width: 14, height: 14 });
  return Buffer.from(await doc.save());
}

const imagesOn = (doc, index) => doc.getPage(index).node.Resources().lookup(PDFName.of('XObject'))?.keys().length ?? 0;

async function drawSignature(page) {
  const pad = page.getByLabel('Drawing area for your signature', { exact: false });
  const box = await pad.boundingBox();
  await page.mouse.move(box.x + 30, box.y + 120);
  await page.mouse.down();
  for (let i = 1; i <= 20; i += 1) await page.mouse.move(box.x + 30 + i * 12, box.y + 120 - Math.sin(i / 2) * 40);
  await page.mouse.up();
}

test.describe('sign and fill PDF', () => {
  test('fills in a form, signs it and dates it', async ({ page }) => {
    await page.goto('/#/sign-fill');
    await page.locator('input[type=file]').first().setInputFiles([{ name: 'Volunteer.pdf', mimeType: 'application/pdf', buffer: await formPdf() }]);
    await expect(page.getByText('This PDF has 4 form fields.', { exact: false })).toBeVisible();

    await page.getByRole('textbox', { name: 'name' }).fill('Ada Lovelace');
    await page.getByRole('combobox', { name: 'day' }).selectOption('Sunday');
    await page.getByRole('radio', { name: 'size: M' }).check();
    await page.getByRole('checkbox', { name: 'agree' }).check();

    await page.getByRole('toolbar').getByRole('button', { name: 'Signature', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add your signature' });
    await expect(dialog.getByRole('button', { name: 'Use signature' })).toBeDisabled();
    await drawSignature(page);
    await dialog.getByRole('button', { name: 'Use signature' }).click();
    await expect(dialog).toBeHidden();
    const signature = page.getByRole('img', { name: 'Signature on page 1' });
    await expect(signature).toBeFocused();
    await signature.press('Shift+ArrowDown');

    await page.getByRole('toolbar').getByRole('button', { name: 'Date' }).click();
    const date = page.getByRole('textbox', { name: 'Date on page 1' });
    await date.fill('9 December 2026');
    await expect(page.getByText('4 fields filled · 1 signature · 1 item added')).toBeVisible();

    await page.getByRole('button', { name: 'Save signed PDF' }).click();
    await expect(page.getByRole('heading', { name: 'Your signed PDF is ready' })).toBeVisible();
    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.name).toBe('Volunteer-signed.pdf');
    const doc = await PDFDocument.load(result.bytes);
    const form = doc.getForm();
    expect(form.getTextField('name').getText()).toBe('Ada Lovelace');
    expect(form.getDropdown('day').getSelected()).toEqual(['Sunday']);
    expect(form.getRadioGroup('size').getSelected()).toBe('M');
    expect(form.getCheckBox('agree').isChecked()).toBe(true);
    expect(imagesOn(doc, 0)).toBe(1);
    expect((await inspectPdf(result.bytes)).pages[0].text).toContain('9 December 2026');

    // Back to the same pages to change something.
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByRole('textbox', { name: 'name' })).toHaveValue('Ada Lovelace');
  });

  test('adds text and checkmarks to a PDF without a form', async ({ page }) => {
    await page.goto('/#/sign-fill');
    await addFiles(page, 'letter-3.pdf');
    await expect(page.getByText('This PDF has no form fields.', { exact: false })).toBeVisible();
    await expect(page.getByText('Lock the form')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save PDF' })).toBeDisabled();

    await page.getByRole('toolbar').getByRole('button', { name: 'Text' }).click();
    await page.getByRole('textbox', { name: /Text on page \d/ }).fill('Approved by Ada');
    // Writing the standard font can't hold is drawn as a picture instead.
    await page.getByRole('toolbar').getByRole('button', { name: 'Text' }).click();
    await page.getByRole('textbox', { name: /Text on page \d/ }).last().fill('Ελένη');
    await page.getByRole('toolbar').getByRole('button', { name: 'Checkmark' }).click();
    const check = page.getByRole('img', { name: /Checkmark on page/ });
    await check.press('Delete');
    await expect(check).toHaveCount(0);

    await page.getByRole('button', { name: 'Save PDF' }).click();
    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.name).toBe('letter-3-filled.pdf');
    const pdf = await inspectPdf(result.bytes);
    expect(pdf.pages).toHaveLength(3);
    expect(pdf.pages.map((p) => p.text).join(' ')).toContain('Approved by Ada');
    const doc = await PDFDocument.load(result.bytes);
    expect([0, 1, 2].reduce((sum, index) => sum + imagesOn(doc, index), 0)).toBeGreaterThanOrEqual(1);
  });

  test('won’t put non-Latin writing into a form field', async ({ page }) => {
    await page.goto('/#/sign-fill');
    await page.locator('input[type=file]').first().setInputFiles([{ name: 'Volunteer.pdf', mimeType: 'application/pdf', buffer: await formPdf() }]);
    const name = page.getByRole('textbox', { name: 'name' });
    await name.fill('Ελένη');
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await page.getByRole('button', { name: 'Save PDF' }).click();
    await expect(page.locator('.alert__title', { hasText: 'Some fields can’t hold this text' })).toBeVisible();
  });

  test('types a signature on a rotated page', async ({ page }) => {
    await page.goto('/#/sign-fill');
    await addFiles(page, 'rotated-4.pdf');
    await page.getByRole('region', { name: 'Page 2 of 4' }).scrollIntoViewIfNeeded();
    await page.getByRole('toolbar').getByRole('button', { name: 'Signature', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add your signature' });
    await dialog.getByRole('tab', { name: 'Type' }).click();
    await dialog.getByRole('textbox', { name: 'Your name' }).fill('Ada Lovelace');
    await dialog.getByRole('radio', { name: 'Blue ink' }).check();
    await dialog.getByRole('button', { name: 'Use signature' }).click();
    await page.getByRole('button', { name: 'Save signed PDF' }).click();
    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    const original = await inspectPdf(new Uint8Array(await (await import('node:fs/promises')).readFile(new URL('../fixtures/pdf/rotated-4.pdf', import.meta.url))));
    const signed = await inspectPdf(result.bytes);
    expect(signed.pages.map((p) => p.rotation)).toEqual(original.pages.map((p) => p.rotation));
    const doc = await PDFDocument.load(result.bytes);
    expect([0, 1, 2, 3].reduce((sum, index) => sum + imagesOn(doc, index), 0)).toBe(1);
  });
});
