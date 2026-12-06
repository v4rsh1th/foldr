// GIF maker: turns a short part of a video into a GIF (or, for Instagram,
// a small MP4) with optional meme or subtitle captions. The video plays in a
// preview with the crop box and captions drawn over it; a second, hidden
// copy of the video is seeked frame by frame to capture the output, which
// the GIF worker encodes. Nothing leaves the device.

import { GIF } from '../config.js';
import { PdfWorkerClient, CancelledError } from '../worker-client.js';
import { createExportManager } from '../export-manager.js';
import { sanitizeFilename } from '../core/filenames.js';
import { formatBytes, pluralize } from '../core/format.js';
import {
  CROP_ASPECTS, FIT_LADDER, PRESETS, SIZE_LIMITS, VIDEO_ACCEPT,
  captionFontSize, clampTrim, detectContentBounds, estimateGifBytes, estimateMp4Bytes, fitAspect, formatSeconds, formatTime,
  frameTimes, isVideoFile, layoutCaption, mergeContentBounds, moveCrop, mp4Bitrate, outputFrameCount, outputSize, pickFitStep,
  resizeCrop, scaleRect, videoBaseName,
} from '../core/gif-maker.js';
import { h, uid, frameScheduler } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { createDropZone } from '../ui/drop-zone.js';
import { createResultPanel } from '../ui/result-panel.js';
import { announce, toast } from '../ui/notifications.js';
import { createToolHeader, createStatusArea, createActionBar, alertBox, toolById } from './tool-shell.js';

const SEND_TO = [
  { id: 'imessage', title: 'iMessage', description: 'A GIF, 480 px. Plays in Messages, WhatsApp, Discord and most apps.' },
  { id: 'instagram', title: 'Instagram', description: 'A short MP4 video, sharper and smaller than a GIF. Instagram DMs handle videos better than GIF files. No sound.' },
  { id: 'small', title: 'Small file', description: 'A GIF made as sharp as possible while staying under a size limit.' },
];

const CAPTION_FONT = '"Inter", "Inter Fallback", Arial, sans-serif';
const ANALYSIS_WIDTH = 160;
const HANDLE_HIT = 22;
const LOAD_TIMEOUT_MS = 20_000;

// ---- Drawing ---------------------------------------------------------------------

/** Draws the captions inside `rect`. The same code draws the preview and every output frame. */
function drawCaptions(ctx, rect, captions, style) {
  const meme = style === 'meme';
  const weight = meme ? 900 : 650;
  const font = (size) => `${weight} ${size}px ${CAPTION_FONT}`;
  const measure = (text, size) => {
    ctx.font = font(size);
    return ctx.measureText(text).width;
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = '#000';
  ctx.fillStyle = '#fff';
  for (const position of ['top', 'bottom']) {
    const raw = captions[position].trim();
    if (!raw) continue;
    const text = meme ? raw.toLocaleUpperCase() : raw;
    const { lines, fontSize } = layoutCaption(text, {
      measure, maxWidth: rect.width * 0.92, fontSize: captionFontSize(rect.width, rect.height, style), maxLines: 2,
    });
    const lineHeight = fontSize * 1.14;
    const margin = rect.height * (meme ? 0.035 : 0.06);
    let y = position === 'top' ? rect.y + margin : rect.y + rect.height - margin - lineHeight * lines.length;
    ctx.font = font(fontSize);
    ctx.lineWidth = fontSize * (meme ? 0.18 : 0.13);
    for (const line of lines) {
      const x = rect.x + rect.width / 2;
      ctx.strokeText(line, x, y);
      ctx.fillText(line, x, y);
      y += lineHeight;
    }
  }
  ctx.restore();
}

function renderFrame(ctx, source, crop, width, height, captions, style) {
  ctx.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
  drawCaptions(ctx, { x: 0, y: 0, width, height }, captions, style);
}

// ---- Video helpers -----------------------------------------------------------------

function once(target, events, timeoutMs = LOAD_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const [ok, ...failures] = events;
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(ok, onOk);
      failures.forEach((name) => target.removeEventListener(name, onFail));
    };
    const onOk = () => { cleanup(); resolve(); };
    const onFail = () => { cleanup(); reject(target.error ?? new Error('Video error')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Video timed out')); }, timeoutMs);
    target.addEventListener(ok, onOk);
    failures.forEach((name) => target.addEventListener(name, onFail));
  });
}

async function seekTo(video, time) {
  // A hair past the frame's start, so rounding never lands on the previous frame.
  const target = Math.min(Math.max(0, time + 0.001), video.duration);
  if (Math.abs(video.currentTime - target) < 0.0005 && video.readyState >= 2) return;
  const seeked = once(video, ['seeked', 'error']);
  video.currentTime = target;
  await seeked;
  if (video.readyState < 2) await once(video, ['loadeddata', 'error']);
}

// Files written by some recorders (MediaRecorder WebM) don't store their
// duration. Seeking far past the end makes the browser work it out.
async function resolveDuration(video) {
  if (Number.isFinite(video.duration)) return;
  const changed = once(video, ['durationchange', 'error']);
  video.currentTime = Number.MAX_SAFE_INTEGER;
  await changed;
  await seekTo(video, 0);
}

function describeVideoError(error) {
  if (error?.code === 4 || error?.code === 3) {
    return 'This video can’t be played in this browser. iPhone videos are often in HEVC, which some browsers can’t open: try Safari, or set the iPhone’s Camera › Formats to “Most Compatible”.';
  }
  return 'This video couldn’t be opened. It may be damaged or in a format this browser doesn’t support.';
}

// ---- The tool -------------------------------------------------------------------------

export function mount({ container, initialFiles = [] }) {
  const tool = toolById('gif-maker');
  const header = createToolHeader(tool);
  const client = new PdfWorkerClient(new URL('../workers/gif-worker.js', import.meta.url), { name: 'foldr-gif' });

  let video = null; // { file, url, name, width, height, duration }
  let trim = { start: 0, end: 0 };
  let aspect = 'whole';
  let content = null; // the picture without black bars, in video pixels
  let crop = null;
  const captions = { top: '', bottom: '' };
  let style = 'meme';
  let loop = 'forward';
  let preset = 'imessage';
  let limit = SIZE_LIMITS[1].id;
  let mp4 = null; // null while unknown
  let estimate = null; // { key, bytes, step }
  let estimateTimer = 0;
  let loadToken = 0;
  let exportManager = null;
  let resultUrl = null;
  let hasResult = false;
  let downloaded = true;
  let captureQueue = Promise.resolve();

  // Runs capture-video work one task at a time (size estimates and exports).
  const exclusive = (task) => {
    const run = captureQueue.then(task, task);
    captureQueue = run.catch(() => {});
    return run;
  };

  const notice = h('div', { class: 'stack' });
  const dropZone = createDropZone({
    accept: VIDEO_ACCEPT,
    title: 'Choose a video',
    hint: 'or drag and drop it here. MP4, MOV and WebM, including iPhone videos and screen recordings.',
    buttonLabel: 'Select video',
    onFiles: (list) => onFiles(list),
  });

  // ---- Preview stage -------------------------------------------------------------

  const preview = h('video', { class: 'gif-stage__video', muted: true, playsInline: true, preload: 'auto', disablePictureInPicture: true });
  const capture = h('video', { class: 'visually-hidden', muted: true, playsInline: true, preload: 'auto', 'aria-hidden': 'true', tabIndex: -1 });
  const overlay = h('canvas', {
    class: 'gif-stage__overlay',
    tabIndex: 0,
    role: 'img',
    'aria-label': 'Crop area. Drag it, or use the arrow keys, to choose what’s in the picture. Drag a corner to resize it.',
  });
  const stage = h('div', { class: 'gif-stage' }, preview, overlay);
  const playButton = h('button', { type: 'button', class: 'btn btn--secondary', onClick: togglePlay }, icon('play'), h('span', { text: 'Play clip' }));
  const soundButton = h('button', { type: 'button', class: 'icon-btn', 'aria-pressed': 'false', 'aria-label': 'Sound in the preview', title: 'Sound in the preview', onClick: toggleSound }, icon('soundOff'));
  const timeLabel = h('span', { class: 'gif-stage__time muted small', 'aria-live': 'off' });

  // ---- Trim timeline ------------------------------------------------------------------

  const range = h('div', { class: 'trim__range' });
  const playhead = h('div', { class: 'trim__playhead', 'aria-hidden': 'true' });
  const startHandle = h('div', { class: 'trim__handle trim__handle--start', role: 'slider', tabIndex: 0, 'aria-label': 'Clip start' });
  const endHandle = h('div', { class: 'trim__handle trim__handle--end', role: 'slider', tabIndex: 0, 'aria-label': 'Clip end' });
  const track = h('div', { class: 'trim__track' }, range, playhead, startHandle, endHandle);
  const trimInfo = h('p', { class: 'trim__info small', 'aria-live': 'polite' });
  const trimSection = h('div', { class: 'trim' },
    h('div', { class: 'cluster trim__header' },
      h('h2', { class: 'tool-section__title', text: 'Clip' }),
      trimInfo,
    ),
    track,
    h('p', { class: 'field__hint', text: `Drag the handles to pick up to ${GIF.maxClipSeconds} seconds, or click the timeline to jump there. Arrow keys move a handle by 0.1 s (Shift: 1 s).` }),
  );

  // ---- Options ----------------------------------------------------------------------------

  function segmented(legend, options, value, onChange) {
    const name = uid('gif-option');
    const inputs = options.map((option) => h('input', { type: 'radio', name, value: option.id, checked: option.id === value }));
    const element = h('fieldset', { class: 'segmented' },
      h('legend', { text: legend }),
      h('div', { class: 'segmented__options' },
        options.map((option, index) => h('label', { class: 'segmented__option' }, inputs[index], h('span', { text: option.label })))),
    );
    element.addEventListener('change', (event) => onChange(event.target.value));
    return {
      element,
      inputs,
      set(next) { inputs.forEach((input) => { input.checked = input.value === next; }); },
    };
  }

  const aspectControl = segmented('Crop', CROP_ASPECTS, aspect, (value) => setAspect(value));
  const blackNotice = h('div');

  const captionField = (label, key, placeholder) => {
    const id = uid('gif-caption');
    const input = h('input', { id, class: 'input', type: 'text', maxLength: 120, autocomplete: 'off', placeholder });
    input.setAttribute('spellcheck', 'true');
    input.addEventListener('input', () => {
      captions[key] = input.value;
      drawOverlay();
      scheduleEstimate();
    });
    return { input, field: h('div', { class: 'field' }, h('label', { class: 'field__label', for: id, text: label }), input) };
  };
  const topCaption = captionField('Top text', 'top', 'When the plan actually works');
  const bottomCaption = captionField('Bottom text', 'bottom', 'Optional');
  const styleControl = segmented('Caption style', [{ id: 'meme', label: 'Meme' }, { id: 'subtitle', label: 'Subtitle' }], style, (value) => {
    style = value;
    drawOverlay();
  });
  const loopControl = segmented('Loop', [{ id: 'forward', label: 'Normal' }, { id: 'boomerang', label: 'Boomerang' }], loop, (value) => {
    loop = value;
    render();
    scheduleEstimate();
  });

  const sendName = uid('gif-send');
  const sendInputs = SEND_TO.map((option) => h('input', { type: 'radio', name: sendName, value: option.id, checked: option.id === preset }));
  const limitId = uid('gif-limit');
  const limitSelect = h('select', { id: limitId, class: 'input input--narrow', onChange: (event) => { limit = event.target.value; render(); scheduleEstimate(); } },
    SIZE_LIMITS.map((option) => h('option', { value: option.id, text: option.label, selected: option.id === limit })));
  const limitField = h('div', { class: 'field gif-limit' }, h('label', { class: 'field__label', for: limitId, text: 'Size limit' }), limitSelect);
  const sendGroup = h('fieldset', { class: 'choice-group' },
    h('legend', { text: 'Send to' }),
    SEND_TO.map((option, index) => h('label', { class: 'choice' },
      sendInputs[index],
      h('span', { class: 'choice__title', text: option.title }),
      h('span', { class: 'choice__desc', text: option.description }),
    )),
    limitField,
  );
  sendGroup.addEventListener('change', (event) => {
    if (event.target.name !== sendName) return;
    preset = event.target.value;
    render();
    scheduleEstimate();
  });
  const mp4Notice = h('div');

  const editor = h('div', { class: 'stack', hidden: true },
    h('section', { class: 'panel stack', 'aria-label': 'Preview' },
      stage,
      h('div', { class: 'cluster gif-stage__controls' }, playButton, soundButton, timeLabel),
      blackNotice,
      trimSection,
    ),
    h('section', { class: 'panel stack', 'aria-label': 'Picture and captions' },
      aspectControl.element,
      h('div', { class: 'option-fields' }, topCaption.field, bottomCaption.field),
      h('div', { class: 'option-fields' }, styleControl.element, loopControl.element),
    ),
    h('section', { class: 'panel stack', 'aria-label': 'Output' }, sendGroup, mp4Notice),
  );

  const actionBar = createActionBar({ label: 'Make GIF', icon: 'film', onClick: runMake });
  const status = createStatusArea({ client, onBusyChange: render });
  const inputSection = h('section', { class: 'tool-section' }, notice, dropZone.element, editor, actionBar.element, capture);
  container.append(h('div', { class: 'tool' }, header.element, inputSection, status.element));

  client.request('capabilities').then((caps) => {
    mp4 = caps.mp4;
    render();
  }).catch(() => {
    mp4 = false;
    render();
  });
  // Canvas text only uses a web font once it has loaded.
  document.fonts?.load(`900 32px ${CAPTION_FONT}`).then(() => drawOverlay()).catch(() => {});

  // ---- Choosing a video ----------------------------------------------------------------

  function onFiles(list) {
    if (status.busy) return;
    const file = [...list].find(isVideoFile);
    if (!file) {
      toast('Choose a video file, such as an MP4 or MOV.', { type: 'error' });
      return;
    }
    if (list.length > 1) toast('The GIF maker uses one video at a time, so only the first one was opened.', { type: 'info' });
    if (hasResult) backToOptions();
    loadVideo(file);
  }

  async function loadVideo(file) {
    const token = ++loadToken;
    unloadVideo();
    const url = URL.createObjectURL(file);
    notice.replaceChildren(h('p', { class: 'muted small', text: `Opening ${file.name || 'video'}…` }));
    dropZone.setDisabled(true);
    try {
      const ready = Promise.all([once(preview, ['loadeddata', 'error']), once(capture, ['loadeddata', 'error'])]);
      preview.src = url;
      capture.src = url;
      await ready;
      await Promise.all([resolveDuration(preview), resolveDuration(capture)]);
      if (token !== loadToken) return;
      if (!preview.videoWidth || !preview.videoHeight) throw Object.assign(new Error('No picture'), { code: 'no-video' });
      video = {
        file, url, name: file.name || 'clip', width: preview.videoWidth, height: preview.videoHeight, duration: preview.duration,
      };
      trim = clampTrim({ start: 0, end: Math.min(GIF.defaultClipSeconds, video.duration) }, video.duration);
      stage.style.setProperty('--ratio', String(video.width / video.height));
      content = await exclusive(findPicture);
      if (token !== loadToken) return;
      crop = fitAspect(content, ratioOf(aspect));
      notice.replaceChildren();
      blackNotice.replaceChildren(content.black ? alertBox({
        tone: 'warning',
        title: 'This video looks completely black',
        message: 'Streaming apps such as Netflix and Disney+ block screen recording, so recordings of them come out black. Clips from YouTube, or videos saved to your device, work.',
      }) : '');
      preview.currentTime = trim.start;
      render();
      resizeOverlay();
      announce(`Opened ${video.name}, ${formatTime(video.duration)} long`);
      scheduleEstimate(0);
    } catch (error) {
      if (token !== loadToken) return;
      URL.revokeObjectURL(url);
      preview.removeAttribute('src');
      capture.removeAttribute('src');
      video = null;
      const message = error?.code === 'no-video'
        ? 'This file has no picture. Choose a video rather than an audio file.'
        : describeVideoError(preview.error ?? capture.error ?? error);
      notice.replaceChildren(alertBox({ tone: 'error', title: 'This video couldn’t be opened', message }));
      render();
    } finally {
      if (token === loadToken) dropZone.setDisabled(status.busy);
    }
  }

  /** Samples a few frames to find black bars, so the default crop leaves them out. */
  async function findPicture() {
    const scale = ANALYSIS_WIDTH / video.width;
    const width = ANALYSIS_WIDTH;
    const height = Math.max(1, Math.round(video.height * scale));
    const canvas = h('canvas', { width, height });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const found = [];
    for (const fraction of [0.2, 0.5, 0.8]) {
      await seekTo(capture, video.duration * fraction);
      ctx.drawImage(capture, 0, 0, width, height);
      found.push(detectContentBounds(ctx.getImageData(0, 0, width, height).data, width, height));
    }
    const merged = mergeContentBounds(found, width, height);
    const bounds = scaleRect(merged, 1 / scale);
    // Snap to the frame edges and keep inside it after scaling back up.
    const x = merged.x === 0 ? 0 : Math.round(bounds.x);
    const y = merged.y === 0 ? 0 : Math.round(bounds.y);
    const right = merged.x + merged.width === width ? video.width : Math.min(video.width, Math.round(bounds.x + bounds.width));
    const bottom = merged.y + merged.height === height ? video.height : Math.min(video.height, Math.round(bounds.y + bounds.height));
    return { x, y, width: right - x, height: bottom - y, black: merged.black };
  }

  function unloadVideo() {
    preview.pause();
    if (video) URL.revokeObjectURL(video.url);
    video = null;
    content = null;
    crop = null;
    estimate = null;
  }

  // ---- Preview playback ------------------------------------------------------------------

  const ratioOf = (id) => CROP_ASPECTS.find((option) => option.id === id)?.ratio ?? null;

  function togglePlay() {
    if (!video) return;
    if (preview.paused) {
      if (preview.currentTime < trim.start || preview.currentTime >= trim.end - 0.05) preview.currentTime = trim.start;
      preview.play().catch(() => {});
    } else {
      preview.pause();
    }
  }

  function toggleSound() {
    preview.muted = !preview.muted;
    soundButton.setAttribute('aria-pressed', String(!preview.muted));
    soundButton.replaceChildren(icon(preview.muted ? 'soundOff' : 'soundOn'));
  }

  // The preview plays only the chosen clip, on a loop.
  function tick() {
    if (!video) return;
    if (!preview.paused && (preview.currentTime >= trim.end || preview.currentTime < trim.start - 0.25)) {
      preview.currentTime = trim.start;
    }
    updatePlayhead();
    if (!preview.paused) requestAnimationFrame(tick);
  }
  preview.addEventListener('play', () => {
    requestAnimationFrame(tick);
    renderPlayButton();
  });
  preview.addEventListener('pause', renderPlayButton);
  preview.addEventListener('seeked', updatePlayhead);

  function renderPlayButton() {
    const playing = !preview.paused;
    playButton.replaceChildren(icon(playing ? 'pause' : 'play'), h('span', { text: playing ? 'Pause' : 'Play clip' }));
  }

  function updatePlayhead() {
    if (!video) return;
    playhead.style.left = `${(preview.currentTime / video.duration) * 100}%`;
    timeLabel.textContent = `${formatTime(preview.currentTime)} / ${formatTime(video.duration)}`;
  }

  // ---- Trimming ----------------------------------------------------------------------------

  function setTrim(next, moved) {
    trim = clampTrim(next, video.duration, moved);
    renderTrim();
    scheduleEstimate();
  }

  function renderTrim() {
    if (!video) return;
    const percent = (time) => `${(time / video.duration) * 100}%`;
    range.style.left = percent(trim.start);
    range.style.width = percent(trim.end - trim.start);
    startHandle.style.left = percent(trim.start);
    endHandle.style.left = percent(trim.end);
    for (const [handle, value] of [[startHandle, trim.start], [endHandle, trim.end]]) {
      handle.setAttribute('aria-valuemin', '0');
      handle.setAttribute('aria-valuemax', video.duration.toFixed(1));
      handle.setAttribute('aria-valuenow', value.toFixed(1));
      handle.setAttribute('aria-valuetext', formatTime(value));
    }
    trimInfo.textContent = `${formatTime(trim.start)} – ${formatTime(trim.end)} · ${formatSeconds(trim.end - trim.start)}`;
  }

  const timeAt = (event) => {
    const box = track.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * video.duration;
  };

  function showFrame(time) {
    preview.pause();
    if (typeof preview.fastSeek === 'function') preview.fastSeek(time);
    else preview.currentTime = time;
  }

  for (const [handle, key] of [[startHandle, 'start'], [endHandle, 'end']]) {
    handle.addEventListener('pointerdown', (event) => {
      if (!video || status.busy) return;
      event.preventDefault();
      event.stopPropagation();
      handle.setPointerCapture(event.pointerId);
      handle.focus();
      const move = (moveEvent) => {
        setTrim({ ...trim, [key]: timeAt(moveEvent) }, key);
        showFrame(trim[key]);
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        preview.currentTime = trim[key];
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('keydown', (event) => {
      if (!video || status.busy) return;
      const step = event.shiftKey ? 1 : 0.1;
      const moves = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step, PageDown: -5, PageUp: 5 };
      let value;
      if (event.key in moves) value = trim[key] + moves[event.key];
      else if (event.key === 'Home') value = 0;
      else if (event.key === 'End') value = video.duration;
      else return;
      event.preventDefault();
      setTrim({ ...trim, [key]: value }, key);
      preview.pause();
      preview.currentTime = trim[key];
    });
  }

  // Clicking inside the clip moves the playhead; clicking elsewhere moves the
  // whole clip there, which is the quickest way to find a scene.
  track.addEventListener('pointerdown', (event) => {
    if (!video || status.busy || event.target.closest('.trim__handle')) return;
    const time = timeAt(event);
    if (time < trim.start || time > trim.end) {
      const length = trim.end - trim.start;
      setTrim({ start: time, end: time + length }, 'start');
    }
    preview.pause();
    preview.currentTime = Math.min(Math.max(time, trim.start), trim.end);
  });

  // ---- Cropping -----------------------------------------------------------------------------

  function setAspect(next) {
    aspect = next;
    aspectControl.set(next);
    if (!video) return;
    if (next !== 'free') crop = fitAspect(content, ratioOf(next));
    drawOverlay();
    render();
    scheduleEstimate();
  }

  const frameRect = () => ({ width: video.width, height: video.height });

  function resizeOverlay() {
    if (!video) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(overlay.clientWidth * ratio);
    const height = Math.round(overlay.clientHeight * ratio);
    if (overlay.width !== width || overlay.height !== height) {
      overlay.width = width;
      overlay.height = height;
    }
    drawOverlay();
  }
  const scheduleResize = frameScheduler(resizeOverlay);
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleResize) : null;
  resizeObserver?.observe(stage);

  function drawOverlay() {
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (!video || !crop || !overlay.width) return;
    const scale = overlay.width / video.width;
    const dpr = window.devicePixelRatio || 1;
    const box = scaleRect(crop, scale);
    // Dim what's cut away.
    ctx.fillStyle = 'rgb(0 0 0 / 0.6)';
    ctx.beginPath();
    ctx.rect(0, 0, overlay.width, overlay.height);
    ctx.rect(box.x, box.y, box.width, box.height);
    ctx.fill('evenodd');
    drawCaptions(ctx, box, captions, style);
    const cropped = crop.width < video.width - 1 || crop.height < video.height - 1;
    if (cropped || aspect !== 'whole') {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 * dpr;
      ctx.strokeRect(box.x + dpr, box.y + dpr, box.width - 2 * dpr, box.height - 2 * dpr);
      const arm = Math.min(18 * dpr, box.width / 3, box.height / 3);
      ctx.lineWidth = 4 * dpr;
      for (const [cx, cy, sx, sy] of [[box.x, box.y, 1, 1], [box.x + box.width, box.y, -1, 1], [box.x, box.y + box.height, 1, -1], [box.x + box.width, box.y + box.height, -1, -1]]) {
        ctx.beginPath();
        ctx.moveTo(cx + sx * 2 * dpr, cy + sy * arm);
        ctx.lineTo(cx + sx * 2 * dpr, cy + sy * 2 * dpr);
        ctx.lineTo(cx + sx * arm, cy + sy * 2 * dpr);
        ctx.stroke();
      }
    }
  }

  /** Converts a pointer position to video pixels. */
  const videoPoint = (event) => {
    const box = overlay.getBoundingClientRect();
    return { x: ((event.clientX - box.left) / box.width) * video.width, y: ((event.clientY - box.top) / box.height) * video.height };
  };

  function cornerAt(point) {
    const tolerance = (HANDLE_HIT / overlay.getBoundingClientRect().width) * video.width;
    const corners = {
      nw: [crop.x, crop.y], ne: [crop.x + crop.width, crop.y], sw: [crop.x, crop.y + crop.height], se: [crop.x + crop.width, crop.y + crop.height],
    };
    return Object.keys(corners).find((key) => Math.hypot(point.x - corners[key][0], point.y - corners[key][1]) <= tolerance) ?? null;
  }

  const inside = (point) => point.x >= crop.x && point.x <= crop.x + crop.width && point.y >= crop.y && point.y <= crop.y + crop.height;

  overlay.addEventListener('pointermove', (event) => {
    if (!video || event.buttons) return;
    const point = videoPoint(event);
    const corner = cornerAt(point);
    overlay.style.cursor = corner ? (corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize') : (inside(point) && aspect !== 'whole' ? 'move' : 'pointer');
  });

  overlay.addEventListener('pointerdown', (event) => {
    if (!video || status.busy) return;
    const startPoint = videoPoint(event);
    const corner = cornerAt(startPoint);
    const movable = !corner && aspect !== 'whole' && inside(startPoint);
    const startCrop = { ...crop };
    let dragged = false;
    overlay.setPointerCapture(event.pointerId);
    const move = (moveEvent) => {
      const point = videoPoint(moveEvent);
      if (!dragged && Math.hypot(point.x - startPoint.x, point.y - startPoint.y) < video.width * 0.01) return;
      dragged = true;
      if (corner) {
        // Resizing "Whole picture" makes it a free crop.
        if (aspect === 'whole') {
          aspect = 'free';
          aspectControl.set('free');
          render();
        }
        crop = resizeCrop(startCrop, corner, point.x, point.y, frameRect(), ratioOf(aspect));
      } else if (movable) {
        crop = moveCrop(startCrop, point.x - startPoint.x, point.y - startPoint.y, frameRect());
      }
      drawOverlay();
    };
    const up = () => {
      overlay.removeEventListener('pointermove', move);
      overlay.removeEventListener('pointerup', up);
      overlay.removeEventListener('pointercancel', up);
      if (dragged) scheduleEstimate();
      else togglePlay();
    };
    overlay.addEventListener('pointermove', move);
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);
  });

  overlay.addEventListener('keydown', (event) => {
    if (!video || status.busy) return;
    const step = (event.shiftKey ? 0.1 : 0.01) * Math.max(video.width, video.height);
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      togglePlay();
      return;
    }
    if (!(event.key in moves) || aspect === 'whole') return;
    event.preventDefault();
    crop = moveCrop(crop, ...moves[event.key], frameRect());
    drawOverlay();
    scheduleEstimate();
  });

  // ---- Settings and size estimate --------------------------------------------------------------

  /** Encoder settings for the chosen preset (for "Small file", the step picked from the estimate). */
  function settingsFor(step = estimate?.step ?? 0) {
    if (preset === 'small') return { format: 'gif', ...FIT_LADDER[step] };
    return PRESETS[preset];
  }

  const outputSeconds = (fps) => outputFrameCount(trim.end - trim.start, fps, loop) / fps;

  const estimateKey = () => JSON.stringify({
    trim, crop: crop && Object.values(crop).map(Math.round), preset, limit, loop, captions,
  });

  function scheduleEstimate(delay = GIF.estimateDelayMs) {
    clearTimeout(estimateTimer);
    if (!video) return;
    if (preset === 'instagram') {
      const { maxSide, fps } = PRESETS.instagram;
      const { width, height } = outputSize(crop, maxSide);
      estimate = { key: estimateKey(), bytes: estimateMp4Bytes({ bitrate: mp4Bitrate(width, height, fps), seconds: outputSeconds(fps) }), step: 0 };
      render();
      return;
    }
    estimate = estimate && { ...estimate, stale: true };
    render();
    estimateTimer = setTimeout(() => {
      if (status.busy || !video) return;
      exclusive(measureGif).then((result) => {
        if (result) {
          estimate = result;
          render();
        }
      }).catch((error) => {
        if (error?.code !== 'cancelled') console.info('Foldr: size estimate failed:', error?.message);
      });
    }, delay);
  }

  /** Encodes a few sample frames to estimate the GIF's size, and picks the "Small file" step. */
  async function measureGif({ whileMaking = false } = {}) {
    if (!video || (status.busy && !whileMaking)) return null;
    const key = estimateKey();
    const base = FIT_LADDER[0];
    const size = outputSize(crop, base.maxSide);
    const canvas = h('canvas', { width: size.width, height: size.height });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const frames = [];
    const length = trim.end - trim.start;
    for (let index = 0; index < GIF.estimateSamples; index += 1) {
      await seekTo(capture, trim.start + (length * (index + 0.5)) / GIF.estimateSamples);
      if (key !== estimateKey()) return null;
      renderFrame(ctx, capture, crop, size.width, size.height, captions, style);
      frames.push({ pixels: ctx.getImageData(0, 0, size.width, size.height).data.buffer, width: size.width, height: size.height });
    }
    const { bytesPerFrame } = await client.request('estimate', { frames, colors: base.colors }, { transfer: frames.map((frame) => frame.pixels) });
    if (key !== estimateKey()) return null;
    const sample = { ...size, colors: base.colors };
    const bytesFor = (step) => {
      const out = outputSize(crop, step.maxSide);
      return estimateGifBytes({ sampleBytes: bytesPerFrame, sample, ...out, colors: step.colors, frames: outputFrameCount(length, step.fps, loop) });
    };
    const step = preset === 'small' ? pickFitStep(limitBytes(), bytesFor) : 0;
    return { key, step, bytes: bytesFor(preset === 'small' ? FIT_LADDER[step] : PRESETS[preset]), bytesFor };
  }

  const limitBytes = () => SIZE_LIMITS.find((option) => option.id === limit).bytes;

  // ---- Rendering ------------------------------------------------------------------------------

  function render() {
    const busy = status.busy;
    const loaded = Boolean(video);
    dropZone.setCompact(loaded);
    dropZone.setDisabled(busy);
    editor.hidden = !loaded;
    actionBar.element.hidden = !loaded;
    limitField.hidden = preset !== 'small';
    for (const input of sendInputs) input.disabled = busy || (input.value === 'instagram' && mp4 === false);
    if (preset === 'instagram' && mp4 === false) {
      preset = 'imessage';
      sendInputs.forEach((input) => { input.checked = input.value === preset; });
    }
    mp4Notice.replaceChildren(mp4 === false
      ? alertBox({ tone: 'info', message: 'This browser can’t create MP4 videos, so Instagram isn’t available. Choose iMessage or Small file to make a GIF, which you can also send on Instagram.' })
      : '');
    for (const control of [aspectControl, styleControl, loopControl]) control.inputs.forEach((input) => { input.disabled = busy; });
    topCaption.input.disabled = busy;
    bottomCaption.input.disabled = busy;
    limitSelect.disabled = busy;
    playButton.disabled = !loaded;
    if (!loaded) return;

    renderTrim();
    updatePlayhead();
    const settings = settingsFor();
    const out = outputSize(crop, settings.maxSide);
    const fresh = estimate && !estimate.stale && estimate.key === estimateKey();
    const sizeText = fresh ? `about ${formatBytes(estimate.bytes)}` : 'estimating size…';
    actionBar.update({
      enabled: !busy && Boolean(crop),
      text: `${formatSeconds(trim.end - trim.start)} · ${out.width} × ${out.height} · ${sizeText}`,
      buttonLabel: settings.format === 'mp4' ? 'Make video' : 'Make GIF',
    });
  }

  // ---- Making the file ------------------------------------------------------------------------------

  /**
   * Captures every frame and encodes the file. With `stopAbove`, gives up
   * as soon as the file is clearly going to be larger, and returns the
   * projected size instead.
   */
  async function encode(job, settings, onProgress, { attempt, stopAbove } = {}) {
    const { format, fps } = settings;
    const size = outputSize(job.crop, settings.maxSide);
    const times = frameTimes({ start: job.trim.start, end: job.trim.end, fps, loop: job.loop });
    const bitrate = format === 'mp4' ? mp4Bitrate(size.width, size.height, fps) : undefined;
    await client.request('begin', { ...settings, ...size, bitrate, frames: times.length });
    const canvas = h('canvas', { width: size.width, height: size.height });
    const ctx = canvas.getContext('2d', { willReadFrequently: format === 'gif' });
    const label = format === 'gif' ? `Making the GIF${attempt > 1 ? ` (try ${attempt})` : ''}` : 'Making the video';
    let inFlight = null;
    for (const [index, time] of times.entries()) {
      await seekTo(capture, time);
      // client.cancel() drops the worker; stop capturing rather than start a new one.
      if (!client.worker) throw new CancelledError();
      renderFrame(ctx, capture, job.crop, size.width, size.height, job.captions, job.style);
      const payload = format === 'gif'
        ? { pixels: ctx.getImageData(0, 0, size.width, size.height).data.buffer }
        : { bitmap: await createImageBitmap(canvas) };
      if (inFlight) {
        const { bytes } = await inFlight;
        if (stopAbove && bytes > stopAbove) return { over: true, projected: (bytes * times.length) / index };
      }
      inFlight = client.request('frame', payload, { transfer: [payload.pixels ?? payload.bitmap] });
      onProgress({ phase: 'process', label, done: index + 1, total: times.length });
    }
    await inFlight;
    onProgress({ phase: 'write', label: format === 'gif' ? 'Writing the GIF' : 'Writing the video' });
    const { blob } = await client.request('finish');
    return { blob, format, ...size, frames: times.length, fps };
  }

  async function makeSmall(job, onProgress) {
    const target = limitBytes();
    const measured = job.estimate ?? await measureGif({ whileMaking: true });
    let step = measured?.step ?? 0;
    for (let attempt = 1; ; attempt += 1) {
      const last = attempt === GIF.maxFitAttempts || step === FIT_LADDER.length - 1;
      const result = await encode(job, { format: 'gif', ...FIT_LADDER[step] }, onProgress, { attempt, stopAbove: last ? null : target * 1.15 });
      const bytes = result.over ? result.projected : result.blob.size;
      if (!result.over && (bytes <= target || last)) return { ...result, limit: target };
      // Scale the estimates by how far off this one was, then jump to the
      // step that should fit.
      const correction = measured ? bytes / Math.max(1, measured.bytesFor(FIT_LADDER[step])) : 1;
      const next = measured ? pickFitStep(target, (candidate) => measured.bytesFor(candidate) * correction, step + 1) : step + 1;
      step = Math.min(FIT_LADDER.length - 1, Math.max(step + 1, next));
    }
  }

  async function runMake() {
    if (!video || status.busy) return;
    clearTimeout(estimateTimer);
    preview.pause();
    const job = {
      trim: { ...trim }, crop: { ...crop }, captions: { ...captions }, style, loop, preset,
      estimate: estimate?.key === estimateKey() ? estimate : null,
      name: videoBaseName(video.name),
    };
    await status.run({
      phases: ['process', 'write', 'download'],
      task: (onProgress) => exclusive(() => (job.preset === 'small' ? makeSmall(job, onProgress) : encode(job, PRESETS[job.preset], onProgress))),
      onSuccess: (result) => showResult(result, job),
    });
  }

  function showResult(result, job) {
    exportManager?.dispose();
    exportManager = createExportManager();
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(result.blob);
    const gif = result.format === 'gif';
    const extension = gif ? '.gif' : '.mp4';
    const output = exportManager.createOutput({
      blob: result.blob,
      name: sanitizeFilename(job.name, { extension, fallback: 'clip' }),
      extension,
      extra: { meta: `${result.width} × ${result.height} · ${pluralize(result.frames, 'frame')} · ${formatBytes(result.blob.size)}` },
    });
    hasResult = true;
    downloaded = false;
    inputSection.hidden = true;

    const over = result.limit && result.blob.size > result.limit;
    const previewElement = gif
      ? h('img', { class: 'gif-result__preview', src: resultUrl, alt: 'The finished GIF' })
      : h('video', { class: 'gif-result__preview', src: resultUrl, autoplay: true, loop: true, muted: true, playsInline: true, 'aria-label': 'The finished video' });
    const content = h('div', { class: 'stack' },
      h('div', { class: 'gif-result' }, previewElement),
      over && alertBox({
        tone: 'warning',
        message: `This GIF is ${formatBytes(result.blob.size)}, still over the ${formatBytes(result.limit)} limit at the smallest settings. Make the clip shorter, or crop it tighter.`,
      }),
      !gif && alertBox({ tone: 'info', message: 'The video has no sound. In an Instagram chat, tap the photo icon and choose it from your gallery.' }),
    );
    const backButton = h('button', { type: 'button', class: 'btn btn--ghost', onClick: backToOptions }, icon('back'), 'Change settings');
    const title = gif ? 'Your GIF is ready' : 'Your video is ready';
    const panel = createResultPanel({
      title,
      subtitle: `${formatSeconds(job.trim.end - job.trim.start)}${job.loop === 'boomerang' ? ' boomerang' : ''} · ${formatBytes(result.blob.size)}`,
      outputs: [output],
      exportManager,
      tone: over ? 'warning' : 'success',
      content,
      share: true,
      onStartOver: startOver,
      startOverLabel: 'Use another video',
      onDownloaded: () => { downloaded = true; },
    });
    panel.element.lastElementChild.prepend(backButton);
    status.show(panel.element);
    panel.focus();
    announce(title);
  }

  function backToOptions() {
    exportManager?.dispose();
    exportManager = null;
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = null;
    hasResult = false;
    downloaded = true;
    status.clear();
    inputSection.hidden = false;
    render();
    resizeOverlay();
  }

  function startOver() {
    backToOptions();
    loadToken += 1;
    unloadVideo();
    preview.removeAttribute('src');
    capture.removeAttribute('src');
    notice.replaceChildren();
    blackNotice.replaceChildren();
    render();
  }

  render();
  if (initialFiles.length) onFiles(initialFiles);

  return {
    focus: header.focus,
    onFiles,
    isDirty: () => status.busy || (hasResult && !downloaded),
    unmount() {
      loadToken += 1;
      clearTimeout(estimateTimer);
      resizeObserver?.disconnect();
      client.cancel();
      exportManager?.dispose();
      if (resultUrl) URL.revokeObjectURL(resultUrl);
      unloadVideo();
      preview.removeAttribute('src');
      capture.removeAttribute('src');
    },
  };
}
