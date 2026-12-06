import path from 'node:path';
import { test, expect, download, fixtureDir } from './fixtures.js';

test.afterEach(async ({ problems }) => {
  expect(problems).toEqual([]);
});

const videos = path.join(fixtureDir, '..', 'videos');
// 2 s with a 440 Hz tone (VP8 + Opus).
const tone = path.join(videos, 'tone-320x240.webm');
// 3 s of moving shapes and no soundtrack.
const silentClip = path.join(videos, 'letterboxed-320x240.webm');
const extract = (page) => page.locator('.action-bar').getByRole('button', { name: /^Extract / });

async function open(page, file) {
  await page.goto('/#/video-to-audio');
  await expect(page.getByRole('heading', { level: 1, name: 'Video to Audio' })).toBeVisible();
  await page.locator('input[type=file]').first().setInputFiles(file);
  await expect(page.getByRole('list', { name: 'Selected video' })).toContainText(path.basename(file));
}

test.describe('Video to Audio', () => {
  test('saves the soundtrack as an MP3', async ({ page }) => {
    await open(page, tone);
    await expect(extract(page)).toHaveText('Extract MP3');
    await page.getByLabel('Quality').selectOption('128');
    await extract(page).click();
    await expect(page.getByRole('heading', { name: 'Your MP3 is ready' })).toBeVisible();
    await expect(page.getByText(/^0:02 · 128 kbps · stereo · /)).toBeVisible();
    await expect(page.getByLabel('The extracted audio')).toBeVisible();
    await expect(page.getByText('This soundtrack is silent')).toHaveCount(0);

    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.name).toBe('tone-320x240.mp3');
    const bytes = Buffer.from(result.bytes);
    // An MPEG-1 Layer III frame sync (lamejs writes no ID3 tag).
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1] & 0xfe).toBe(0xfa);
    // About 2 s at 128 kbps ≈ 32 KB.
    expect(bytes.length).toBeGreaterThan(20_000);
    expect(bytes.length).toBeLessThan(50_000);
  });

  test('saves a mono WAV', async ({ page }) => {
    await open(page, tone);
    await page.getByRole('radio', { name: /WAV/ }).check();
    await expect(page.getByLabel('Quality')).toBeHidden();
    await page.getByLabel('Channels').selectOption('mono');
    await extract(page).click();
    await expect(page.getByRole('heading', { name: 'Your WAV is ready' })).toBeVisible();
    const result = await download(page, page.getByRole('button', { name: 'Download' }));
    expect(result.name).toBe('tone-320x240.wav');
    const bytes = Buffer.from(result.bytes);
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(bytes.subarray(8, 12).toString('latin1')).toBe('WAVE');
    expect(bytes.readUInt16LE(22)).toBe(1);
    expect(bytes.readUInt32LE(24)).toBe(44100);
    // Roughly 2 s of 16-bit mono at 44.1 kHz, and not silent.
    const seconds = bytes.readUInt32LE(40) / (44100 * 2);
    expect(seconds).toBeGreaterThan(1.5);
    expect(seconds).toBeLessThan(2.5);
    let peak = 0;
    for (let offset = 44 + 44100; offset < bytes.length - 1; offset += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(offset)));
    expect(peak).toBeGreaterThan(5000);
  });

  test('explains when a video has no sound', async ({ page }) => {
    await open(page, silentClip);
    await extract(page).click();
    await expect(page.getByRole('alert')).toContainText('No sound could be found in this video');
  });

  test('is offered for videos chosen on the home screen', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type=file]').first().setInputFiles(tone);
    await expect(page.getByRole('link', { name: /Video to Audio/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /GIF Maker/ })).toBeVisible();
    await page.getByRole('link', { name: /Video to Audio/ }).click();
    await expect(page.getByRole('list', { name: 'Selected video' })).toContainText('tone-320x240.webm');
  });
});
