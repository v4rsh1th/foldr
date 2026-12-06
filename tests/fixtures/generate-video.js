// Generates the video fixtures used by the GIF maker and Video to Audio tests. Run with
// `node tests/fixtures/generate-video.js`. The output is committed, so tests
// don't depend on this script, but it documents how the clip is made.
//
// letterboxed-320x240.webm: 3 seconds of moving shapes recorded with
// Chromium's MediaRecorder (VP8, no audio), with 30 px black bars at the top
// and bottom like a widescreen film on a 4:3 frame. MediaRecorder doesn't
// write a duration, which the GIF maker has to work out itself.

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from '@playwright/test';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'videos');
// Lets the AudioContext start without a click.
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d');
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 600_000 });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    const started = performance.now();
    const draw = () => {
      const t = (performance.now() - started) / 1000;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 320, 240);
      const gradient = ctx.createLinearGradient(0, 30, 320, 210);
      gradient.addColorStop(0, '#2563eb');
      gradient.addColorStop(1, '#f59e0b');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 30, 320, 180);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(40 + ((t * 80) % 240), 120, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText(t.toFixed(1), 20, 64);
    };
    draw();
    recorder.start();
    await new Promise((resolve) => {
      const loop = () => {
        draw();
        if (performance.now() - started < 3000) requestAnimationFrame(loop);
        else resolve();
      };
      requestAnimationFrame(loop);
    });
    recorder.stop();
    await stopped;
    const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  });
  await writeFile(path.join(dir, 'letterboxed-320x240.webm'), Buffer.from(base64, 'base64'));

  const toneBase64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d');
    const audio = new AudioContext();
    const oscillator = audio.createOscillator();
    oscillator.frequency.value = 440;
    const gain = audio.createGain();
    gain.gain.value = 0.5;
    const destination = audio.createMediaStreamDestination();
    oscillator.connect(gain).connect(destination);
    oscillator.start();
    const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...destination.stream.getAudioTracks()]);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 200_000 });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    const started = performance.now();
    recorder.start();
    await new Promise((resolve) => {
      const loop = () => {
        ctx.fillStyle = '#7c3aed';
        ctx.fillRect(0, 0, 320, 240);
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 24px sans-serif';
        ctx.fillText(((performance.now() - started) / 1000).toFixed(1), 20, 64);
        if (performance.now() - started < 2000) requestAnimationFrame(loop);
        else resolve();
      };
      requestAnimationFrame(loop);
    });
    recorder.stop();
    await stopped;
    oscillator.stop();
    await audio.close();
    const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  });
  await writeFile(path.join(dir, 'tone-320x240.webm'), Buffer.from(toneBase64, 'base64'));
} finally {
  await browser.close();
}
console.log('Wrote tests/fixtures/videos/letterboxed-320x240.webm and tone-320x240.webm');
