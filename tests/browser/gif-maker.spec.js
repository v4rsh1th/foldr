import path from 'node:path';
import { test, expect, download, fixtureDir } from './fixtures.js';

test.afterEach(async ({ problems }) => {
  expect(problems).toEqual([]);
});

// 3 s of moving shapes, 320 × 240 with 30 px black bars top and bottom,
// recorded by MediaRecorder (so the file has no stored duration).
const clip = path.join(fixtureDir, '..', 'videos', 'letterboxed-320x240.webm');
const summary = (page) => page.locator('.action-bar__summary');
const make = (page) => page.locator('.action-bar').getByRole('button', { name: /^Make / });

async function openClip(page) {
  await page.goto('/#/gif-maker');
  await expect(page.getByRole('heading', { level: 1, name: 'GIF Maker' })).toBeVisible();
  await page.locator('input[type=file]').first().setInputFiles(clip);
  // The black bars are left out of the picture: 320 × 180, not 320 × 240.
  await expect(summary(page)).toContainText('3.0 s · 320 × 180 · about');
}

test.describe('GIF maker', () => {
  test('makes a captioned GIF without the black bars', async ({ page }) => {
    await openClip(page);
    await expect(page.locator('.trim__info')).toHaveText('0:00.0 – 0:03.0 · 3.0 s');
    await page.getByLabel('Top text').fill('when the plan works');
    await page.getByRole('radio', { name: 'square' }).check({ force: true });
    await expect(summary(page)).toContainText('180 × 180');
    // Shorten the clip from the end with the keyboard: 3.0 s → 2.0 s.
    await page.getByRole('slider', { name: 'Clip end' }).press('Shift+ArrowLeft');
    await expect(page.locator('.trim__info')).toHaveText('0:00.0 – 0:02.0 · 2.0 s');
    await expect(summary(page)).toContainText(/about \d/);

    await make(page).click();
    await expect(page.getByRole('heading', { name: 'Your GIF is ready' })).toBeVisible();
    // The recording is a hair under 3 s, so 2 s at 15 fps is 29 or 30 frames.
    await expect(page.getByText(/^180 × 180 · (29|30) frames ·/)).toBeVisible();
    await expect(page.getByRole('img', { name: 'The finished GIF' })).toBeVisible();
    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.name).toBe('letterboxed-320x240.gif');
    const bytes = Buffer.from(result.bytes);
    expect(bytes.subarray(0, 6).toString('latin1')).toBe('GIF89a');
    expect([bytes.readUInt16LE(6), bytes.readUInt16LE(8)]).toEqual([180, 180]);
    expect(bytes.includes(Buffer.from('NETSCAPE2.0', 'latin1'))).toBe(true);

    // Back to the settings with everything kept.
    await page.getByRole('button', { name: 'Change settings' }).click();
    await expect(page.getByLabel('Top text')).toHaveValue('when the plan works');
  });

  test('a boomerang plays forward then back, and Small file stays under the limit', async ({ page }) => {
    await openClip(page);
    await page.getByRole('radio', { name: 'boomerang' }).check({ force: true });
    await page.getByRole('radio', { name: /Small file/ }).check();
    await page.getByLabel('Size limit', { exact: true }).selectOption('1');
    await expect(summary(page)).toContainText(/about \d/);
    await make(page).click();
    await expect(page.getByRole('heading', { name: 'Your GIF is ready' })).toBeVisible();
    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.bytes.length).toBeLessThanOrEqual(1024 * 1024);
    // A boomerang of n frames has 2n − 2: forward, then back without the
    // ends. n is about 3 s at whichever frame rate fitted the limit.
    const frames = Number(/· (\d+) frames ·/.exec(await page.locator('.output-item__meta').textContent())[1]);
    const boomerangs = [15, 12, 10, 8].flatMap((fps) => [Math.round(2.95 * fps), 3 * fps]).map((n) => 2 * n - 2);
    expect(boomerangs).toContain(frames);
  });

  test('makes an MP4 for Instagram where the browser can encode H.264', async ({ page }) => {
    await openClip(page);
    const instagram = page.getByRole('radio', { name: /Instagram/ });
    // The size estimate arrives after the encoder capability check, so by
    // then the Instagram option is enabled or not for good.
    await expect(summary(page)).toContainText(/about \d/);
    test.skip(await instagram.isDisabled(), 'This Chromium build has no H.264 encoder');
    await instagram.check();
    await expect(make(page)).toHaveText(/Make video/);
    await make(page).click();
    await expect(page.getByRole('heading', { name: 'Your video is ready' })).toBeVisible();
    const preview = page.getByLabel('The finished video');
    await expect.poll(() => preview.evaluate((video) => video.readyState)).toBeGreaterThanOrEqual(2);
    expect(await preview.evaluate((video) => [video.videoWidth, video.videoHeight])).toEqual([320, 180]);
    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.name).toBe('letterboxed-320x240.mp4');
    const bytes = Buffer.from(result.bytes);
    expect(bytes.subarray(4, 8).toString('latin1')).toBe('ftyp');
    expect(bytes.indexOf('moov')).toBeLessThan(bytes.indexOf('mdat'));
  });

  test('refuses files that are not videos', async ({ page }) => {
    await page.goto('/#/gif-maker');
    await page.locator('input[type=file]').first().setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }]);
    await expect(page.getByText('Choose a video file, such as an MP4 or MOV.')).toBeVisible();
    await page.locator('input[type=file]').first().setInputFiles([{ name: 'broken.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not really a video') }]);
    await expect(page.getByText('This video couldn’t be opened')).toBeVisible();
  });

  test('a video dropped on the home screen is offered to the GIF Maker', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type=file]').first().setInputFiles(clip);
    const chooser = page.locator('section.panel');
    // The GIF Maker and Video to Audio take videos, and To Markdown takes any file.
    await expect(chooser.getByRole('link')).toHaveCount(3);
    await chooser.getByRole('link', { name: /GIF Maker/ }).click();
    await expect(summary(page)).toContainText('320 × 180');
  });
});
