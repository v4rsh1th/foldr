// The dialog for making a signature or initials: draw it with a finger,
// pen or mouse, type it in a handwriting-style font, or upload a photo of
// it on paper (the paper is made transparent). The result is a PNG trimmed
// to the ink, kept in memory only.

import { inkBounds, paperToInk } from '../core/sign-fill.js';
import { h, uid } from './dom.js';
import { icon } from './icons.js';

const INKS = [
  { id: 'black', label: 'Black ink', color: '#111111' },
  { id: 'blue', label: 'Blue ink', color: '#1d3fbf' },
];

// Handwriting fonts that come with the operating system; which one shows
// depends on the device, so each style falls back to a generic cursive.
const STYLES = [
  { id: 'script', family: '"Segoe Script", "Snell Roundhand", "Brush Script MT", "Apple Chancery", cursive' },
  { id: 'hand', family: '"Bradley Hand", "Segoe Print", "Noteworthy", "Comic Sans MS", cursive' },
  { id: 'plain', family: 'var(--font-sans)', italic: true },
];

const UPLOAD_MAX_SIDE = 1600;
const PADDING = 8;

function canvasToPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The signature couldn’t be saved.'))), 'image/png');
  });
}

/** Copies the inked part of `source` (plus a little padding) onto a new canvas, or returns null if it's blank. */
function trimmed(source) {
  const context = source.getContext('2d', { willReadFrequently: true });
  const bounds = inkBounds(context.getImageData(0, 0, source.width, source.height).data, source.width, source.height);
  if (!bounds) return null;
  const canvas = document.createElement('canvas');
  canvas.width = bounds.width + 2 * PADDING;
  canvas.height = bounds.height + 2 * PADDING;
  canvas.getContext('2d').drawImage(source, bounds.x, bounds.y, bounds.width, bounds.height, PADDING, PADDING, bounds.width, bounds.height);
  return canvas;
}

/**
 * Opens the dialog. Resolves with { blob, width, height } (a transparent
 * PNG and its pixel size) or null if cancelled. `kind` is 'signature' or
 * 'initials'.
 */
export function createSignature({ kind = 'signature' } = {}) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const noun = kind === 'initials' ? 'initials' : 'signature';
    let mode = 'draw';
    let ink = INKS[0];
    let result = null;

    // ---- Draw ----
    const drawCanvas = h('canvas', { class: 'sign-pad__canvas', 'aria-label': `Drawing area for your ${noun}. Draw with a mouse, finger or pen, or use the Type tab.` });
    const placeholder = h('div', { class: 'sign-pad__placeholder', text: `Draw your ${noun} here` });
    const drawSurface = h('div', { class: 'sign-pad__surface' }, h('div', { class: 'sign-pad__line' }), placeholder, drawCanvas);
    const strokes = [];
    let current = null;

    function sizeCanvas() {
      const ratio = Math.min(window.devicePixelRatio || 1, 3);
      const { width, height } = drawSurface.getBoundingClientRect();
      if (!width) return;
      drawCanvas.width = Math.round(width * ratio);
      drawCanvas.height = Math.round(height * ratio);
      redraw();
    }

    function redraw() {
      const context = drawCanvas.getContext('2d');
      const scale = drawCanvas.width / (drawSurface.getBoundingClientRect().width || 1);
      context.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
      context.strokeStyle = ink.color;
      context.fillStyle = ink.color;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.lineWidth = 2.6 * scale;
      for (const points of strokes) {
        if (points.length === 1) {
          context.beginPath();
          context.arc(points[0][0] * scale, points[0][1] * scale, 1.3 * scale, 0, Math.PI * 2);
          context.fill();
          continue;
        }
        // Smooth the stroke through the midpoints between samples.
        context.beginPath();
        context.moveTo(points[0][0] * scale, points[0][1] * scale);
        for (let i = 1; i < points.length - 1; i += 1) {
          const [x, y] = points[i];
          const [nx, ny] = points[i + 1];
          context.quadraticCurveTo(x * scale, y * scale, ((x + nx) / 2) * scale, ((y + ny) / 2) * scale);
        }
        const [lx, ly] = points.at(-1);
        context.lineTo(lx * scale, ly * scale);
        context.stroke();
      }
      placeholder.hidden = strokes.length > 0;
      update();
    }

    drawCanvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      drawCanvas.setPointerCapture(event.pointerId);
      const box = drawCanvas.getBoundingClientRect();
      current = [[event.clientX - box.left, event.clientY - box.top]];
      strokes.push(current);
      redraw();
    });
    drawCanvas.addEventListener('pointermove', (event) => {
      if (!current) return;
      const box = drawCanvas.getBoundingClientRect();
      const samples = event.getCoalescedEvents?.() ?? [event];
      for (const sample of samples.length ? samples : [event]) current.push([sample.clientX - box.left, sample.clientY - box.top]);
      redraw();
    });
    const endStroke = () => { current = null; };
    drawCanvas.addEventListener('pointerup', endStroke);
    drawCanvas.addEventListener('pointercancel', endStroke);
    const clearButton = h('button', { type: 'button', class: 'btn btn--ghost', onClick: () => { strokes.length = 0; redraw(); } }, icon('undo'), 'Clear');
    const drawPanel = h('div', { class: 'stack' }, drawSurface);

    // ---- Type ----
    const typedId = uid('typed');
    const typedInput = h('input', { id: typedId, class: 'input', type: 'text', autocomplete: 'name', maxLength: 60, placeholder: kind === 'initials' ? 'e.g. AL' : 'e.g. Ada Lovelace' });
    typedInput.setAttribute('spellcheck', 'false');
    const styleName = uid('style');
    const styleSamples = [];
    const styleChoices = STYLES.map((style, index) => {
      const sample = h('span', { text: '' });
      sample.style.fontFamily = style.family;
      if (style.italic) sample.style.fontStyle = 'italic';
      styleSamples.push(sample);
      return h('label', { class: 'sign-pad__style' },
        h('input', { type: 'radio', name: styleName, value: style.id, checked: index === 0, 'aria-label': `Style ${index + 1}` }),
        sample);
    });
    const typePanel = h('div', { class: 'stack', hidden: true },
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: typedId, text: kind === 'initials' ? 'Your initials' : 'Your name' }), typedInput),
      h('fieldset', { class: 'sign-pad__styles' }, h('legend', { class: 'visually-hidden', text: 'Style' }), styleChoices),
    );
    typedInput.addEventListener('input', () => {
      styleSamples.forEach((sample) => { sample.textContent = typedInput.value; });
      update();
    });
    typePanel.addEventListener('change', update);

    // ---- Upload ----
    const uploadInput = h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', tabIndex: -1 });
    const uploadCanvas = h('canvas', { class: 'sign-pad__canvas', role: 'img', 'aria-label': `Your uploaded ${noun}` });
    const uploadPlaceholder = h('div', { class: 'sign-pad__placeholder', text: 'A photo of your signature on white paper works best' });
    const uploadSurface = h('div', { class: 'sign-pad__surface' }, uploadPlaceholder, uploadCanvas);
    uploadCanvas.style.objectFit = 'contain';
    const uploadError = h('p', { class: 'field__error', role: 'alert' });
    let uploaded = null;
    const uploadButton = h('button', { type: 'button', class: 'btn btn--secondary', onClick: () => uploadInput.click() }, icon('upload'), 'Choose a picture');
    uploadInput.addEventListener('change', async () => {
      const [file] = uploadInput.files;
      uploadInput.value = '';
      if (!file) return;
      uploadError.textContent = '';
      try {
        const bitmap = await createImageBitmap(file);
        const scale = Math.min(1, UPLOAD_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        paperToInk(pixels.data);
        context.putImageData(pixels, 0, 0);
        uploaded = trimmed(canvas);
        if (!uploaded) throw new Error('blank');
        uploadCanvas.width = uploaded.width;
        uploadCanvas.height = uploaded.height;
        uploadCanvas.getContext('2d').drawImage(uploaded, 0, 0);
        uploadPlaceholder.hidden = true;
      } catch {
        uploaded = null;
        uploadPlaceholder.hidden = false;
        uploadError.textContent = 'No signature was found in that picture. Choose a clear photo of dark ink on light paper.';
      }
      update();
    });
    const uploadPanel = h('div', { class: 'stack', hidden: true }, uploadSurface, uploadError, h('div', { class: 'cluster' }, uploadButton), uploadInput);

    // ---- Tabs, ink and actions ----
    const panels = { draw: drawPanel, type: typePanel, upload: uploadPanel };
    const tabs = [['draw', 'Draw'], ['type', 'Type'], ['upload', 'Upload']].map(([id, label]) => {
      const tab = h('button', { type: 'button', class: 'sign-pad__tab', role: 'tab', id: uid('tab'), 'aria-selected': String(id === mode), tabIndex: id === mode ? 0 : -1, text: label });
      tab.addEventListener('click', () => select(id));
      tab.addEventListener('keydown', (event) => {
        const order = Object.keys(panels);
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = order[(order.indexOf(mode) + step + order.length) % order.length];
        select(next);
        tabs[order.indexOf(next)].focus();
      });
      return tab;
    });
    const tabList = h('div', { class: 'sign-pad__tabs', role: 'tablist', 'aria-label': 'How to make it' }, tabs);
    Object.entries(panels).forEach(([id, panel], index) => {
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tabs[index].id);
    });

    const inkName = uid('ink');
    const inkChoices = h('fieldset', { class: 'cluster' },
      h('legend', { class: 'visually-hidden', text: 'Ink colour' }),
      INKS.map((option) => {
        const swatch = h('input', { type: 'radio', class: 'sign-pad__swatch', name: inkName, value: option.id, checked: option === ink, 'aria-label': option.label });
        swatch.style.background = option.color;
        return swatch;
      }));
    inkChoices.addEventListener('change', (event) => {
      ink = INKS.find((option) => option.id === event.target.value) ?? INKS[0];
      redraw();
      styleSamples.forEach((sample) => { sample.style.color = ink.color; });
    });

    const titleId = uid('sign-title');
    const useButton = h('button', { type: 'button', class: 'btn btn--primary', disabled: true }, icon('check'), `Use ${noun}`);
    const cancelButton = h('button', { type: 'button', class: 'btn btn--secondary', text: 'Cancel' });
    const dialog = h('dialog', { class: 'dialog sign-pad', 'aria-labelledby': titleId },
      h('div', { class: 'dialog__body' },
        h('h2', { class: 'dialog__title', id: titleId, text: kind === 'initials' ? 'Add your initials' : 'Add your signature' }),
        tabList,
        drawPanel,
        typePanel,
        uploadPanel,
        h('div', { class: 'sign-pad__row' }, inkChoices, clearButton),
        h('p', { class: 'muted small', text: 'Your signature stays on this device. It isn’t saved after you leave this page.' }),
      ),
      h('div', { class: 'dialog__actions' }, cancelButton, useButton),
    );

    function select(id) {
      mode = id;
      tabs.forEach((tab, index) => {
        const selected = Object.keys(panels)[index] === id;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      });
      Object.entries(panels).forEach(([key, panel]) => { panel.hidden = key !== id; });
      clearButton.hidden = id !== 'draw';
      inkChoices.hidden = id === 'upload';
      if (id === 'draw') requestAnimationFrame(sizeCanvas);
      if (id === 'type') typedInput.focus();
      update();
    }

    function update() {
      const ready = { draw: strokes.length > 0, type: typedInput.value.trim().length > 0, upload: Boolean(uploaded) }[mode];
      useButton.disabled = !ready;
    }

    async function typedCanvas() {
      const style = STYLES[Math.max(0, styleChoices.findIndex((choice) => choice.querySelector('input').checked))];
      const family = style.family.replace('var(--font-sans)', getComputedStyle(document.documentElement).getPropertyValue('--font-sans'));
      const font = `${style.italic ? 'italic ' : ''}400 96px ${family}`;
      await document.fonts?.load(font, typedInput.value).catch(() => {});
      const canvas = document.createElement('canvas');
      const measure = canvas.getContext('2d');
      measure.font = font;
      canvas.width = Math.ceil(measure.measureText(typedInput.value.trim()).width + 96);
      canvas.height = 200;
      const context = canvas.getContext('2d');
      context.font = font;
      context.fillStyle = ink.color;
      context.textBaseline = 'middle';
      context.fillText(typedInput.value.trim(), 48, 100);
      return canvas;
    }

    useButton.addEventListener('click', async () => {
      useButton.disabled = true;
      try {
        const source = mode === 'draw' ? trimmed(drawCanvas) : mode === 'type' ? trimmed(await typedCanvas()) : uploaded;
        if (!source) return;
        result = { blob: await canvasToPng(source), width: source.width, height: source.height };
        dialog.close();
      } finally {
        update();
      }
    });
    cancelButton.addEventListener('click', () => dialog.close());
    const resizeObserver = new ResizeObserver(() => { if (mode === 'draw') sizeCanvas(); });
    dialog.addEventListener('close', () => {
      resizeObserver.disconnect();
      dialog.remove();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
      resolve(result);
    });

    clearButton.hidden = false;
    document.body.append(dialog);
    dialog.showModal();
    resizeObserver.observe(drawSurface);
    sizeCanvas();
    tabs[0].focus();
  });
}
