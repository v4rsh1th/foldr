// Sign & Fill PDF: fills in a PDF's form fields right on its pages, and adds
// signatures, initials, text, dates and checkmarks anywhere on them. Things
// placed on a page can be dragged, resized and removed, with a pointer or
// the keyboard. Signatures are pictures, like ink on paper; they aren't
// certificate-based digital signatures, and the page says so.
//
// Pages are drawn with PDF.js as they come into view. Positions are kept as
// fractions of each page as displayed, so they don't depend on the screen;
// the PDF worker maps them onto the page (operations/sign-fill.js).

import { createFileManager } from '../file-manager.js';
import { createExportManager } from '../export-manager.js';
import { openPreview } from '../pdf-renderer.js';
import {
  TEXT_LINE_HEIGHT, canWriteWithStandardFont, clampRect, displaySize, pdfRectToDisplay, signedName,
} from '../core/sign-fill.js';
import { sanitizeFilename } from '../core/filenames.js';
import { pluralize } from '../core/format.js';
import { h, uid } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { createDropZone } from '../ui/drop-zone.js';
import { renderFileList } from '../ui/file-list.js';
import { createResultPanel } from '../ui/result-panel.js';
import { createSignature } from '../ui/signature-pad.js';
import { announce, toast } from '../ui/notifications.js';
import { createToolHeader, createStatusArea, createActionBar, alertBox, toolById } from './tool-shell.js';

const TEXT_SIZE = 12; // points
const SIGNATURE_WIDTH = 170; // points
const INITIALS_WIDTH = 60;
const CHECK_SIZE = 16;
const NUDGE = 0.005;
const BIG_NUDGE = 0.05;
const RESIZE_STEP = 1.1;
const ITEM_NAMES = { signature: 'Signature', initials: 'Initials', text: 'Text', date: 'Date', check: 'Checkmark' };

const measureContext = document.createElement('canvas').getContext('2d');
const TEXT_FONT = 'Helvetica, Arial, sans-serif';

/** The width of `text` in points at `size` points, in the font the PDF will use (or its look-alike). */
function textWidth(text, size) {
  measureContext.font = `${size}px ${TEXT_FONT}`;
  return measureContext.measureText(text).width;
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), 'image/png');
  });
}

/** A checkmark drawn as a transparent PNG. */
async function checkmarkImage() {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  const context = canvas.getContext('2d');
  context.strokeStyle = '#111';
  context.lineWidth = 12;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  context.moveTo(14, 52);
  context.lineTo(38, 76);
  context.lineTo(82, 20);
  context.stroke();
  return { blob: await canvasToBlob(canvas), width: 96, height: 96 };
}

/** Text the standard PDF font can't write (Greek, Chinese, emoji…), drawn as a transparent PNG instead. */
async function textImage(text, sizePt) {
  const scale = 4;
  const font = `${sizePt * scale}px ${TEXT_FONT}`;
  measureContext.font = font;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(measureContext.measureText(text).width + 4);
  canvas.height = Math.ceil(sizePt * TEXT_LINE_HEIGHT * scale);
  const context = canvas.getContext('2d');
  context.font = font;
  context.fillStyle = '#000';
  context.textBaseline = 'middle';
  context.fillText(text, 2, canvas.height / 2);
  return { blob: await canvasToBlob(canvas), width: canvas.width, height: canvas.height };
}

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function mount({ container, client, initialFiles = [] }) {
  const tool = toolById('sign-fill');
  const header = createToolHeader(tool);
  let workspace = null; // the open document; see openWorkspace
  let loadToken = 0;
  let exportManager = null;
  let hasResult = false;
  let downloaded = true;
  let nextId = 1;

  const files = createFileManager({ client, multiple: false, onChange: () => onFilesChanged() });
  const dropZone = createDropZone({ multiple: false, onFiles: (list) => files.add(list) });
  const listSlot = h('div');
  const workspaceSlot = h('div', { class: 'stack sign-shrink' });
  const actionBar = createActionBar({ label: 'Save PDF', icon: 'download', onClick: runSave });
  const status = createStatusArea({ client, onBusyChange: () => render() });
  const inputSection = h('section', { class: 'tool-section sign-shrink' }, dropZone.element, listSlot, workspaceSlot, actionBar.element);
  container.append(h('div', { class: 'tool' }, header.element, inputSection, status.element));

  // ---- The document ----------------------------------------------------------------------

  let lastEntryId = null;
  function onFilesChanged() {
    const ready = files.readyEntries[0];
    if ((ready?.id ?? null) !== lastEntryId) {
      lastEntryId = ready?.id ?? null;
      closeWorkspace();
      if (ready) openWorkspace(ready);
    }
    render();
  }

  async function openWorkspace(entry) {
    const token = ++loadToken;
    workspaceSlot.replaceChildren(h('p', { class: 'muted cluster' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Opening the document…'));
    let info;
    let preview;
    try {
      const bytes = await entry.file.arrayBuffer();
      [info, preview] = await Promise.all([
        client.request('readForm', { bytes }, { transfer: [bytes] }),
        openPreview(entry.file),
      ]);
    } catch (error) {
      preview?.destroy();
      if (token !== loadToken) return;
      workspaceSlot.replaceChildren(alertBox({ tone: 'error', title: 'This PDF couldn’t be opened', message: error?.code && error.message ? error.message : 'Its pages couldn’t be shown. If you’re offline, connect once so Foldr can finish downloading, then try again.' }));
      return;
    }
    if (token !== loadToken) {
      preview.destroy();
      return;
    }
    workspace = createWorkspace(entry, info, preview);
    workspaceSlot.replaceChildren(workspace.element);
    render();
  }

  function closeWorkspace() {
    loadToken += 1;
    workspace?.destroy();
    workspace = null;
    workspaceSlot.replaceChildren();
  }

  /**
   * The pages with their form fields and placed items. Owns everything about
   * one open document and is thrown away when another is chosen.
   */
  function createWorkspace(entry, info, preview) {
    const values = new Map(info.fields.map((field) => [field.name, field.value]));
    const initial = new Map(values);
    const fieldControls = new Map(info.fields.map((field) => [field.name, []]));
    const images = new Map(); // id -> { blob, url, width, height }
    const saved = { signature: null, initials: null, check: null };
    const items = [];
    const itemViews = new Map();
    const urls = [];
    let flatten = false;
    let destroyed = false;

    // ---- Pages ----
    const pageViews = info.pages.map((page, pageIndex) => {
      const size = displaySize(page.box, page.rotation);
      const image = h('img', { class: 'sign-page__image', alt: '', hidden: true, draggable: false });
      const placeholder = h('div', { class: 'sign-page__placeholder' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }));
      const layer = h('div', { class: 'sign-page__layer' });
      const element = h('section', { class: 'sign-page', 'aria-label': `Page ${pageIndex + 1} of ${info.pages.length}`, dataset: { index: String(pageIndex) } },
        placeholder, image, layer);
      element.style.aspectRatio = `${size.width} / ${size.height}`;
      return { pageIndex, size, element, image, placeholder, layer, rendered: false };
    });

    async function renderPage(view) {
      if (view.rendered || destroyed) return;
      view.rendered = true;
      try {
        const cssWidth = Math.min(view.element.clientWidth || 800, 1000);
        const ppi = (72 * cssWidth * Math.min(window.devicePixelRatio || 1, 2)) / view.size.width;
        const { canvas } = await preview.renderAtResolution(view.pageIndex, { ppi });
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
        canvas.width = 0;
        if (destroyed || !blob) return;
        const url = URL.createObjectURL(blob);
        urls.push(url);
        view.image.src = url;
        view.image.hidden = false;
        view.placeholder.hidden = true;
      } catch {
        if (destroyed) return;
        view.placeholder.replaceChildren(h('span', { class: 'muted small', text: 'This page couldn’t be shown' }));
      }
    }
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) renderPage(pageViews[Number(target.dataset.index)]);
      }
    }, { rootMargin: '800px 0px' });
    pageViews.forEach((view) => observer.observe(view.element));

    // Lengths in points scale with the page as drawn: --pt is one point in pixels.
    const resizeObserver = new ResizeObserver(() => {
      for (const view of pageViews) view.element.style.setProperty('--pt', `${view.element.clientWidth / view.size.width}px`);
    });
    pageViews.forEach((view) => resizeObserver.observe(view.element));

    // ---- Form fields ----
    function setValue(field, value, source) {
      values.set(field.name, value);
      changed();
      // A field can show in several places; keep them all in step.
      for (const control of fieldControls.get(field.name)) {
        if (control !== source) control.sync();
      }
    }

    function fieldControl(field, widget, widgetIndex) {
      const view = pageViews[widget.pageIndex];
      const rect = pdfRectToDisplay(info.pages[widget.pageIndex].box, info.pages[widget.pageIndex].rotation, widget.rect);
      const heightPt = rect.height * view.size.height;
      const label = field.kind === 'radio' ? `${field.label}: ${widget.option}` : field.label;
      let element;
      let sync = () => {};
      const disabled = field.readOnly;
      if (field.kind === 'text') {
        element = h(field.multiline ? 'textarea' : 'input', { class: 'sign-field__input', 'aria-label': label, disabled, maxLength: field.maxLength ?? undefined });
        if (!field.multiline) element.type = 'text';
        element.setAttribute('spellcheck', 'false');
        sync = () => { element.value = values.get(field.name) ?? ''; validate(); };
        const validate = () => {
          const ok = canWriteWithStandardFont(element.value);
          element.setAttribute('aria-invalid', String(!ok));
          element.title = ok ? '' : 'Form fields can only hold Latin letters. Use the Text tool for other writing.';
        };
        element.addEventListener('input', () => { validate(); setValue(field, element.value, control); });
      } else if (field.kind === 'checkbox' || field.kind === 'radio') {
        element = h('input', { type: field.kind, class: 'sign-field__check', 'aria-label': label, disabled, name: field.kind === 'radio' ? `radio-${field.name}` : undefined });
        sync = () => {
          element.checked = field.kind === 'checkbox' ? Boolean(values.get(field.name)) : values.get(field.name) === widget.option;
        };
        element.addEventListener('change', () => setValue(field, field.kind === 'checkbox' ? element.checked : widget.option, control));
        // Radio buttons can be cleared by clicking the selected one again, as in PDF readers.
        if (field.kind === 'radio') {
          element.addEventListener('click', () => {
            if (values.get(field.name) === widget.option && element.dataset.wasChecked === 'true') {
              element.checked = false;
              setValue(field, null, null);
            }
          });
          element.addEventListener('pointerdown', () => { element.dataset.wasChecked = String(element.checked); });
        }
      } else if (field.kind === 'dropdown' || field.kind === 'list') {
        element = h('select', { class: 'sign-field__input', 'aria-label': label, disabled, multiple: field.multiple || undefined },
          field.kind === 'dropdown' && h('option', { value: '', text: '' }),
          field.options.map((option) => h('option', { value: option, text: option })));
        sync = () => {
          const current = values.get(field.name);
          for (const option of element.options) option.selected = Array.isArray(current) ? current.includes(option.value) : option.value === (current ?? '');
        };
        element.addEventListener('change', () => {
          const selected = [...element.selectedOptions].map((option) => option.value);
          setValue(field, field.kind === 'list' ? selected : selected[0] ?? '', control);
        });
      } else if (field.kind === 'signature') {
        element = h('button', { type: 'button', class: 'sign-field__sign', 'aria-label': `${field.label}: sign here` }, icon('pen', { size: 16 }), h('span', { text: 'Sign here' }));
        element.addEventListener('click', () => addImageItem('signature', { pageIndex: widget.pageIndex, within: rect }));
      }
      const wrapper = h('div', { class: `sign-field sign-field--${field.kind}${field.readOnly ? ' sign-field--readonly' : ''}`, dataset: { field: field.name, widget: String(widgetIndex) } }, element);
      Object.assign(wrapper.style, { left: `${rect.left * 100}%`, top: `${rect.top * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` });
      const fontPt = field.multiline ? Math.min(11, heightPt * 0.6) : Math.min(12, Math.max(6, heightPt * 0.62));
      wrapper.style.fontSize = `calc(var(--pt) * ${fontPt.toFixed(2)})`;
      view.layer.append(wrapper);
      const control = { sync };
      sync();
      return control;
    }
    info.fields.forEach((field) => field.widgets.forEach((widget, index) => {
      fieldControls.get(field.name).push(fieldControl(field, widget, index));
    }));

    // ---- Placed items ----
    async function imageFor(kind, { fresh = false } = {}) {
      if (kind === 'check') {
        saved.check ??= registerImage(await checkmarkImage());
        return saved.check;
      }
      if (saved[kind] && !fresh) return saved[kind];
      const made = await createSignature({ kind });
      if (!made || destroyed) return null;
      saved[kind] = registerImage(made);
      updateToolbar();
      return saved[kind];
    }

    function registerImage({ blob, width, height }) {
      const id = `img${nextId++}`;
      const url = URL.createObjectURL(blob);
      urls.push(url);
      images.set(id, { blob, url, width, height });
      return id;
    }

    /** The page mostly in view, and the middle of the part that shows, as fractions. */
    function placeInView() {
      // The part of the window not covered by the sticky toolbar or the action bar.
      const viewTop = toolbar.getBoundingClientRect().bottom;
      const barTop = actionBar.element.getBoundingClientRect().top;
      const viewBottom = barTop > viewTop ? barTop : window.innerHeight;
      const middle = (viewTop + viewBottom) / 2;
      let best = pageViews[0];
      let bestDistance = Infinity;
      for (const view of pageViews) {
        const box = view.element.getBoundingClientRect();
        const distance = box.top > middle ? box.top - middle : box.bottom < middle ? middle - box.bottom : 0;
        if (distance < bestDistance) { best = view; bestDistance = distance; }
      }
      const box = best.element.getBoundingClientRect();
      const top = Math.max(box.top, viewTop);
      const bottom = Math.min(box.bottom, viewBottom);
      const y = bottom > top ? ((top + bottom) / 2 - box.top) / box.height : 0.5;
      return { pageIndex: best.pageIndex, x: 0.5, y: Math.min(0.9, Math.max(0.1, y)) };
    }

    /** Moves a new item's rect down until it doesn't sit on top of one already on the page. */
    function avoidOverlap(pageIndex, rect) {
      const overlaps = (other) => other.pageIndex === pageIndex
        && rect.left < other.rect.left + other.rect.width && other.rect.left < rect.left + rect.width
        && rect.top < other.rect.top + other.rect.height && other.rect.top < rect.top + rect.height;
      for (let tries = 0; tries < 20; tries += 1) {
        const other = items.find(overlaps);
        if (!other) break;
        rect.top = other.rect.top + other.rect.height + 0.01;
      }
      return clampRect(rect);
    }

    async function addImageItem(kind, { pageIndex, within, fresh } = {}) {
      const imageId = await imageFor(kind, { fresh });
      if (!imageId) return;
      const image = images.get(imageId);
      const place = pageIndex === undefined ? placeInView() : { pageIndex };
      const view = pageViews[place.pageIndex];
      const aspect = image.height / image.width;
      let rect;
      if (within) {
        // Fit inside the signature field, centred.
        const scale = Math.min(within.width * view.size.width, (within.height * view.size.height) / aspect);
        const width = scale / view.size.width;
        const height = (scale * aspect) / view.size.height;
        rect = { left: within.left + (within.width - width) / 2, top: within.top + (within.height - height) / 2, width, height };
      } else {
        const widthPt = { signature: SIGNATURE_WIDTH, initials: INITIALS_WIDTH, check: CHECK_SIZE }[kind];
        const width = Math.min(0.6, widthPt / view.size.width);
        const height = (width * view.size.width * aspect) / view.size.height;
        rect = { left: place.x - width / 2, top: place.y - height / 2, width, height };
      }
      addItem({ type: 'image', kind, imageId, pageIndex: place.pageIndex, rect: within ? clampRect(rect) : avoidOverlap(place.pageIndex, rect) });
    }

    function addTextItem(kind) {
      const place = placeInView();
      const view = pageViews[place.pageIndex];
      const text = kind === 'date' ? new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '';
      const height = (TEXT_SIZE * TEXT_LINE_HEIGHT) / view.size.height;
      const item = { type: 'text', kind, text, pageIndex: place.pageIndex, rect: { left: place.x - 0.1, top: place.y - height / 2, width: 0.2, height } };
      fitText(item);
      item.rect = avoidOverlap(item.pageIndex, item.rect);
      addItem(item);
    }

    /** Sizes a text item's box to its text. */
    function fitText(item) {
      const view = pageViews[item.pageIndex];
      const size = (item.rect.height * view.size.height) / TEXT_LINE_HEIGHT;
      const widthPt = Math.max(textWidth(item.text || 'Type here', size), size * 2) + size * 0.5;
      item.rect.width = Math.min(1, widthPt / view.size.width);
    }

    function addItem(item) {
      item.id = `item${nextId++}`;
      items.push(item);
      const itemView = createItemView(item);
      itemViews.set(item.id, itemView);
      pageViews[item.pageIndex].layer.append(itemView.element);
      changed();
      itemView.focus();
      announce(`${ITEM_NAMES[item.kind]} added to page ${item.pageIndex + 1}. Drag it into place, or use the arrow keys.`);
    }

    function removeItem(item) {
      const index = items.indexOf(item);
      if (index < 0) return;
      items.splice(index, 1);
      itemViews.get(item.id)?.element.remove();
      itemViews.delete(item.id);
      changed();
      announce(`${ITEM_NAMES[item.kind]} removed`);
      pageViews[item.pageIndex].element.focus?.();
    }

    function createItemView(item) {
      const view = pageViews[item.pageIndex];
      const name = `${ITEM_NAMES[item.kind]} on page ${item.pageIndex + 1}`;
      const hintId = uid('item-hint');
      const hint = h('span', { id: hintId, class: 'visually-hidden', text: 'Arrow keys move it, Shift with an arrow key moves it further, plus and minus change its size, and Delete removes it.' });
      const removeButton = h('button', { type: 'button', class: 'sign-item__remove', 'aria-label': `Remove ${name.toLowerCase()}`, onClick: () => removeItem(item) }, icon('close', { size: 14 }));
      const resizeHandle = h('span', { class: 'sign-item__resize', 'aria-hidden': 'true' });
      let content;
      let handle;
      if (item.type === 'image') {
        content = h('img', { class: 'sign-item__image', src: images.get(item.imageId).url, alt: '', draggable: false });
        handle = h('div', { class: 'sign-item__body', tabIndex: 0, role: 'img', 'aria-label': name, 'aria-describedby': hintId }, content);
      } else {
        content = h('input', { type: 'text', class: 'sign-item__text', value: item.text, placeholder: 'Type here', 'aria-label': name, maxLength: 200 });
        content.setAttribute('spellcheck', 'false');
        content.addEventListener('input', () => {
          item.text = content.value;
          fitText(item);
          item.rect = clampRect(item.rect);
          position();
          changed();
        });
        handle = h('button', { type: 'button', class: 'sign-item__grip', 'aria-label': `Move ${name.toLowerCase()}`, 'aria-describedby': hintId }, icon('grip', { size: 14 }));
      }
      const element = h('div', { class: `sign-item sign-item--${item.type}` }, item.type === 'text' ? [handle, content] : handle, removeButton, resizeHandle, hint);

      function position() {
        const { left, top, width, height } = item.rect;
        Object.assign(element.style, { left: `${left * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` });
        if (item.type === 'text') element.style.fontSize = `calc(var(--pt) * ${((height * view.size.height) / TEXT_LINE_HEIGHT).toFixed(2)})`;
      }

      function move(dx, dy) {
        item.rect = clampRect({ ...item.rect, left: item.rect.left + dx, top: item.rect.top + dy });
        position();
        changed();
      }

      function resize(factor, anchor = 'center') {
        const { left, top, width, height } = item.rect;
        const minHeight = 6 / view.size.height;
        const nextHeight = Math.min(1, Math.max(minHeight, height * factor));
        const scale = nextHeight / height;
        const next = { left, top, width: width * scale, height: nextHeight };
        if (item.type === 'text') {
          Object.assign(item.rect, next);
          fitText(item);
        } else {
          item.rect = next;
        }
        if (anchor === 'center') {
          item.rect.left = left + (width - item.rect.width) / 2;
          item.rect.top = top + (height - item.rect.height) / 2;
        }
        item.rect = clampRect(item.rect);
        position();
        changed();
      }

      function drag(event, mode) {
        if (event.button !== 0) return;
        event.preventDefault();
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);
        element.classList.add('sign-item--active');
        const box = view.layer.getBoundingClientRect();
        const start = { x: event.clientX, y: event.clientY, rect: { ...item.rect } };
        const onMove = (moveEvent) => {
          const dx = (moveEvent.clientX - start.x) / box.width;
          const dy = (moveEvent.clientY - start.y) / box.height;
          if (mode === 'move') {
            item.rect = clampRect({ ...start.rect, left: start.rect.left + dx, top: start.rect.top + dy });
            position();
          } else {
            // Resize from the bottom-right corner, keeping the shape.
            const factor = Math.max((start.rect.width + dx) / start.rect.width, (start.rect.height + dy) / start.rect.height);
            item.rect = { ...start.rect };
            resize(Math.max(0.1, factor), 'corner');
            return;
          }
          changed();
        };
        const onEnd = () => {
          target.removeEventListener('pointermove', onMove);
          target.removeEventListener('pointerup', onEnd);
          target.removeEventListener('pointercancel', onEnd);
          element.classList.remove('sign-item--active');
        };
        target.addEventListener('pointermove', onMove);
        target.addEventListener('pointerup', onEnd);
        target.addEventListener('pointercancel', onEnd);
      }

      handle.addEventListener('pointerdown', (event) => drag(event, 'move'));
      resizeHandle.addEventListener('pointerdown', (event) => drag(event, 'resize'));
      handle.addEventListener('keydown', (event) => {
        const step = event.shiftKey ? BIG_NUDGE : NUDGE;
        const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
        if (delta) {
          event.preventDefault();
          move(...delta);
        } else if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          resize(RESIZE_STEP);
        } else if (event.key === '-' || event.key === '_') {
          event.preventDefault();
          resize(1 / RESIZE_STEP);
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault();
          removeItem(item);
        }
      });
      position();
      return { element, focus: () => (item.type === 'text' ? content : handle).focus() };
    }

    // ---- Toolbar, notes and options ----
    const toolButton = (label, iconName, onClick) => h('button', { type: 'button', class: 'btn btn--secondary', onClick }, icon(iconName), label);
    const changeSignature = h('button', { type: 'button', class: 'btn btn--ghost', hidden: true, onClick: () => addImageItem('signature', { fresh: true }) }, 'New signature');
    const changeInitials = h('button', { type: 'button', class: 'btn btn--ghost', hidden: true, onClick: () => addImageItem('initials', { fresh: true }) }, 'New initials');
    const toolbar = h('div', { class: 'sign-toolbar', role: 'toolbar', 'aria-label': 'Add to the page' },
      toolButton('Signature', 'pen', () => addImageItem('signature')),
      changeSignature,
      toolButton('Initials', 'pen', () => addImageItem('initials')),
      changeInitials,
      toolButton('Text', 'text', () => addTextItem('text')),
      toolButton('Date', 'calendar', () => addTextItem('date')),
      toolButton('Checkmark', 'check', () => addImageItem('check')),
    );
    function updateToolbar() {
      changeSignature.hidden = !saved.signature;
      changeInitials.hidden = !saved.initials;
    }

    const fillable = info.fields.filter((field) => field.kind !== 'signature');
    const notes = [];
    if (entry.features?.hasSignatures) {
      notes.push(alertBox({ tone: 'warning', title: 'This PDF is digitally signed', message: 'Any change, including filling it in, makes those digital signatures show as invalid in PDF readers. Only continue if that’s expected, for example when you’re the next person to sign.' }));
    }
    if (info.xfaOnly) {
      notes.push(alertBox({ tone: 'warning', message: 'This form was made for Adobe’s apps only (an XFA form), so its fields can’t be filled here. You can still add text, dates, checkmarks and signatures on the pages.' }));
    } else if (fillable.length) {
      notes.push(alertBox({ tone: 'info', message: `This PDF has ${pluralize(fillable.length, 'form field')}. Fill them in on the pages below, and use the buttons to sign or add anything else.` }));
    } else {
      notes.push(alertBox({ tone: 'info', message: 'This PDF has no form fields. Use Text, Date and Checkmark to fill it in, and Signature or Initials to sign it, then drag each into place.' }));
    }
    notes.push(h('p', { class: 'muted small', text: 'Signatures are added as pictures, like signing on paper. They aren’t certificate-based digital signatures.' }));

    const flattenInput = h('input', { type: 'checkbox', onChange: (event) => { flatten = event.target.checked; } });
    const options = fillable.length > 0 && h('label', { class: 'choice' },
      flattenInput,
      h('span', { class: 'choice__title', text: 'Lock the form' }),
      h('span', { class: 'choice__desc', text: 'Turns the filled-in fields into part of the page, so they can’t be changed.' }),
    );
    const problems = h('div', { class: 'stack' });

    const element = h('div', { class: 'stack sign-workspace sign-shrink' },
      notes,
      options,
      h('div', { class: 'sign-toolbar__wrap' }, toolbar),
      problems,
      h('div', { class: 'sign-pages' }, pageViews.map((view) => view.element)),
    );

    function changed() {
      downloaded = false;
      render();
    }

    return {
      element,
      get summary() {
        const filled = info.fields.filter((field) => !field.readOnly && !sameValue(values.get(field.name), initial.get(field.name))).length;
        const signed = items.filter((item) => item.kind === 'signature' || item.kind === 'initials').length;
        const added = items.length - signed;
        const parts = [];
        if (filled) parts.push(`${pluralize(filled, 'field')} filled`);
        if (signed) parts.push(pluralize(signed, 'signature'));
        if (added) parts.push(`${pluralize(added, 'item')} added`);
        return { text: parts.join(' · '), changed: filled + items.length > 0 || flatten, signed: signed > 0 };
      },

      /** What to send to the PDF worker, or null with the problems shown. */
      async plan() {
        const invalid = info.fields.filter((field) => field.kind === 'text' && !canWriteWithStandardFont(values.get(field.name) ?? ''));
        if (invalid.length) {
          problems.replaceChildren(alertBox({ tone: 'error', title: 'Some fields can’t hold this text', message: `${invalid.map((field) => `“${field.label}”`).join(', ')} contain${invalid.length === 1 ? 's' : ''} letters that form fields can only show in Latin script. Use the Text button to write it on the page instead.` }));
          problems.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          return null;
        }
        problems.replaceChildren();
        const planned = [];
        const used = new Map();
        for (const item of items) {
          if (item.type === 'image') {
            used.set(item.imageId, images.get(item.imageId));
            planned.push({ type: 'image', imageId: item.imageId, pageIndex: item.pageIndex, rect: item.rect });
            continue;
          }
          const text = item.text.trim();
          if (!text) continue;
          if (canWriteWithStandardFont(text)) {
            planned.push({ type: 'text', text, pageIndex: item.pageIndex, rect: item.rect });
          } else {
            // Drawn as a picture, the same size as on screen.
            const view = pageViews[item.pageIndex];
            const size = (item.rect.height * view.size.height) / TEXT_LINE_HEIGHT;
            const picture = await textImage(text, size);
            const id = `text${nextId++}`;
            used.set(id, picture);
            const width = (picture.width / picture.height) * item.rect.height * (view.size.height / view.size.width);
            planned.push({ type: 'image', imageId: id, pageIndex: item.pageIndex, rect: { ...item.rect, width } });
          }
        }
        const imageBytes = {};
        for (const [id, image] of used) imageBytes[id] = await image.blob.arrayBuffer();
        return {
          values: info.fields
            .filter((field) => !field.readOnly && field.kind !== 'signature' && !sameValue(values.get(field.name), initial.get(field.name)))
            .map((field) => ({ name: field.name, value: values.get(field.name) })),
          images: imageBytes,
          items: planned,
          flatten,
        };
      },

      destroy() {
        destroyed = true;
        observer.disconnect();
        resizeObserver.disconnect();
        preview.destroy();
        setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 0);
      },
    };
  }

  // ---- Saving -------------------------------------------------------------------------------

  async function runSave() {
    const entry = files.readyEntries[0];
    if (!entry || !workspace) return;
    const plan = await workspace.plan();
    if (!plan) return;
    if (!plan.values.length && !plan.items.length && !plan.flatten) {
      toast('Fill in a field or add something to the page first.', { type: 'info' });
      return;
    }
    const signed = workspace.summary.signed;
    await status.run({
      phases: ['load', 'process', 'write', 'verify'],
      task: async (onProgress) => {
        const bytes = await entry.file.arrayBuffer();
        return client.request('signAndFill', { bytes, plan }, {
          transfer: [bytes, ...Object.values(plan.images)],
          onProgress,
        });
      },
      onSuccess: (result) => showResult(entry, result, signed),
    });
  }

  function showResult(entry, result, signed) {
    exportManager?.dispose();
    exportManager = createExportManager();
    const output = exportManager.createOutput({ buffer: result.buffer, name: sanitizeFilename(signedName(entry.name, signed)), pageCount: result.pageCount });
    hasResult = true;
    downloaded = false;
    inputSection.hidden = true;
    const title = signed ? 'Your signed PDF is ready' : 'Your filled-in PDF is ready';
    const panel = createResultPanel({
      title,
      subtitle: entry.name,
      outputs: [output],
      exportManager,
      onStartOver: startOver,
      startOverLabel: 'Sign or fill another PDF',
      share: true,
      onDownloaded: () => { downloaded = true; },
    });
    panel.element.lastElementChild.prepend(h('button', { type: 'button', class: 'btn btn--ghost', onClick: backToEditing }, icon('back'), 'Keep editing'));
    status.show(panel.element);
    panel.focus();
    announce(title);
  }

  function backToEditing() {
    exportManager?.dispose();
    exportManager = null;
    hasResult = false;
    status.clear();
    inputSection.hidden = false;
    render();
  }

  function startOver() {
    backToEditing();
    files.clear();
    downloaded = true;
  }

  function render() {
    const busy = status.busy;
    const entry = files.entries[0];
    dropZone.element.hidden = Boolean(entry);
    listSlot.replaceChildren(entry
      ? renderFileList(files.entries, { disabled: busy, onRemove: (id) => files.remove(id), onReplace: (id, file) => files.replace(id, file), onRetry: (id) => files.retry(id) })
      : '');
    const summary = workspace?.summary;
    actionBar.element.hidden = !workspace;
    actionBar.update({
      enabled: Boolean(workspace) && !busy && summary.changed,
      text: summary?.text || 'Fill in fields or add a signature to save.',
      buttonLabel: summary?.signed ? 'Save signed PDF' : 'Save PDF',
    });
  }

  render();
  if (initialFiles.length) files.add(initialFiles.slice(0, 1));

  return {
    focus: header.focus,
    onFiles: (list) => {
      if (status.busy) return;
      if (hasResult) backToEditing();
      files.add(list);
    },
    // Work on the pages isn't saved anywhere, so leaving with changes asks first.
    isDirty: () => status.busy || (Boolean(workspace?.summary.changed) && !downloaded),
    unmount() {
      closeWorkspace();
      exportManager?.dispose();
      files.clear();
    },
  };
}
