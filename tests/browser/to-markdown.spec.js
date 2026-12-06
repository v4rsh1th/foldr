import { test, expect, download, fixturePath } from './fixtures.js';
import {
  makeDocx, makePptx, makeXlsx, makeEpub, makeExifJpeg, makeTaggedMp3, zipFiles,
} from '../fixtures/documents.js';

test.afterEach(async ({ problems }) => {
  expect(problems).toEqual([]);
});

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const convert = (page) => page.locator('.action-bar').getByRole('button', { name: 'Convert to Markdown' });
const preview = (page) => page.getByLabel('Markdown preview');

async function open(page, files) {
  await page.goto('/#/to-markdown');
  await expect(page.getByRole('heading', { level: 1, name: 'To Markdown' })).toBeVisible();
  await page.locator('input[type=file]').first().setInputFiles(files);
}

/** A PNG of large black text on white, drawn in the page, for text recognition. */
async function textPicture(page) {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 400;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#000';
    context.font = 'bold 72px Arial, sans-serif';
    context.fillText('Meeting at noon', 60, 160);
    context.fillText('Room 42', 60, 280);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(base64, 'base64');
}

test.describe('To Markdown', () => {
  test('converts a Word document and downloads it as .md', async ({ page }) => {
    await open(page, [{ name: 'Quarterly Report.docx', mimeType: DOCX, buffer: makeDocx() }]);
    await expect(page.getByRole('list', { name: 'Selected files' })).toContainText('Word ·');
    // Text recognition is only offered when there are pictures, PDFs or ZIPs.
    await expect(page.getByRole('checkbox', { name: /Recognise text/ })).toBeHidden();
    await convert(page).click();
    await expect(page.getByRole('heading', { name: 'Your Markdown is ready' })).toBeVisible();
    await expect(preview(page)).toContainText('# Quarterly Report');
    await expect(preview(page)).toContainText('Sales were **strong** this *quarter*.');
    await expect(preview(page)).toContainText('| North | 1,200 |');
    await expect(page.getByText(/^Word → Markdown · \d+ words · /)).toBeVisible();

    const result = await download(page, page.getByRole('button', { name: 'Download', exact: true }));
    expect(result.name).toBe('Quarterly Report.md');
    const markdown = new TextDecoder().decode(result.bytes);
    expect(markdown).toContain('## Highlights\n\n- New customers\n- Repeat orders');
    expect(markdown).toContain('[the dashboard](https://example.com/dash)');
  });

  test('converts several files at once, with a preview of each and a ZIP', async ({ page }) => {
    await open(page, [
      { name: 'deck.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: makePptx() },
      { name: 'sales.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: makeXlsx() },
      { name: 'book.epub', mimeType: 'application/epub+zip', buffer: makeEpub() },
      { name: 'people.csv', mimeType: 'text/csv', buffer: Buffer.from('name,city\nAda,London\n') },
      { name: 'page.html', mimeType: 'text/html', buffer: Buffer.from('<h1>Hi</h1><p>A <a href="https://e.com">link</a></p>') },
      { name: 'data.json', mimeType: 'application/json', buffer: Buffer.from('{"ok":true}') },
    ]);
    await convert(page).click();
    await expect(page.getByRole('heading', { name: '6 files converted to Markdown' })).toBeVisible();
    await expect(preview(page)).toContainText('## Welcome to Foldr');
    const picker = page.getByLabel('File to preview');
    await picker.selectOption({ label: 'sales.xlsx' });
    await expect(preview(page)).toContainText('| Widget \\| large | 12.5 | 2025-12-09 | 25% | TRUE |');
    await picker.selectOption({ label: 'book.epub' });
    await expect(preview(page)).toContainText('- **Author:** Ada Writer');
    await picker.selectOption({ label: 'people.csv' });
    await expect(preview(page)).toContainText('| Ada | London |');
    await picker.selectOption({ label: 'page.html' });
    await expect(preview(page)).toContainText('# Hi\n\nA [link](https://e.com)');
    await picker.selectOption({ label: 'data.json' });
    await expect(preview(page)).toContainText('"ok": true');

    const zip = await download(page, page.getByRole('button', { name: /Download all as ZIP/ }));
    expect(zip.name).toBe('markdown.zip');
    const names = Buffer.from(zip.bytes).toString('latin1');
    for (const name of ['deck.md', 'sales.md', 'book.md', 'people.md', 'page.md', 'data.md']) expect(names).toContain(name);
  });

  test('reads the text of a PDF', async ({ page }) => {
    await open(page, fixturePath('letter-3.pdf'));
    await expect(page.getByRole('checkbox', { name: /Recognise text/ })).toBeVisible();
    await convert(page).click();
    await expect(page.getByRole('heading', { name: 'Your Markdown is ready' })).toBeVisible();
    await expect(preview(page)).toContainText('Alpha 1');
    await expect(preview(page)).toContainText('Alpha 3');
  });

  test('converts each file in a ZIP and points out GPS locations', async ({ page }) => {
    const archive = zipFiles({
      'docs/report.docx': makeDocx(),
      'photos/photo.jpg': makeExifJpeg(),
      'music/song.mp3': makeTaggedMp3(),
      'notes.txt': 'Remember the milk.',
      'tool.exe': Buffer.from([0x4d, 0x5a, 0, 0]),
      '__MACOSX/._notes.txt': 'junk',
    });
    await open(page, [{ name: 'bundle.zip', mimeType: 'application/zip', buffer: archive }]);
    await page.getByRole('checkbox', { name: /Recognise text/ }).uncheck();
    await convert(page).click();
    await expect(page.getByRole('heading', { name: 'Your Markdown is ready' })).toBeVisible();
    await expect(page.getByText('Includes GPS location')).toBeVisible();
    await expect(preview(page)).toContainText('# bundle.zip');
    await expect(preview(page)).toContainText('## docs/report.docx\n\n### Quarterly Report');
    await expect(preview(page)).toContainText('- **Camera:** Canon EOS R5');
    await expect(preview(page)).toContainText('- **Location:** 51.500000, -0.127667');
    await expect(preview(page)).toContainText('- **Artist:** The Examples');
    await expect(preview(page)).toContainText('## notes.txt\n\nRemember the milk.');
    await expect(preview(page)).toContainText('## Skipped files\n\n- tool.exe: not a format To Markdown can read');
    await expect(preview(page)).not.toContainText('__MACOSX');
  });

  test('recognises text in a picture', async ({ page }) => {
    test.slow(); // The first run downloads and starts the text recogniser.
    await page.goto('/#/to-markdown');
    const picture = await textPicture(page);
    await page.locator('input[type=file]').first().setInputFiles([{ name: 'sign.png', mimeType: 'image/png', buffer: picture }]);
    await expect(page.getByRole('checkbox', { name: /Recognise text/ })).toBeChecked();
    await convert(page).click();
    await expect(page.getByRole('heading', { name: 'Your Markdown is ready' })).toBeVisible({ timeout: 60_000 });
    await expect(preview(page)).toContainText('- **Dimensions:** 1200 × 400 pixels');
    await expect(preview(page)).toContainText('## Text in the image');
    await expect(preview(page)).toContainText(/Meeting at noon/i);
    await expect(preview(page)).toContainText(/Room 42/i);
  });

  test('explains files it can’t convert', async ({ page }) => {
    await open(page, [{ name: 'fake.docx', mimeType: DOCX, buffer: Buffer.from('not really a document') }]);
    await convert(page).click();
    await expect(page.getByText('1 file couldn’t be converted')).toBeVisible();
    await expect(page.getByText(/fake\.docx: /)).toBeVisible();
    await page.getByRole('button', { name: 'Back to files' }).click();
    await expect(page.getByRole('list', { name: 'Selected files' })).toContainText('fake.docx');

    await page.locator('input[type=file]').first().setInputFiles([{ name: 'program.exe', mimeType: 'application/octet-stream', buffer: Buffer.from([0x4d, 0x5a]) }]);
    await expect(page.getByText(/To Markdown reads PDF, Word/)).toBeVisible();
  });

  test('a document dropped on the home screen is offered to To Markdown', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type=file]').first().setInputFiles([{ name: 'report.docx', mimeType: DOCX, buffer: makeDocx() }]);
    const chooser = page.locator('section.panel');
    await expect(chooser.getByRole('link')).toHaveCount(1);
    await chooser.getByRole('link', { name: /To Markdown/ }).click();
    await expect(page.getByRole('list', { name: 'Selected files' })).toContainText('report.docx');
  });
});
