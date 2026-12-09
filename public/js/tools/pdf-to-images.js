// PDF to Images: saves the pages of a PDF as JPEG or PNG pictures, drawn by
// PDF.js on the device at the chosen resolution. Several pages can be
// downloaded together as a ZIP.

import { createFileManager } from '../file-manager.js';
import { createExportManager } from '../export-manager.js';
import { openPreview } from '../pdf-renderer.js';
import { CancelledError } from '../worker-client.js';
import { parsePageList } from '../core/page-ranges.js';
import { RENDER_RESOLUTIONS, pageImageName } from '../core/image-pdf.js';
import { formatBytes, pluralize } from '../core/format.js';
import { h, uid } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { createDropZone } from '../ui/drop-zone.js';
import { renderFileList } from '../ui/file-list.js';
import { createResultPanel } from '../ui/result-panel.js';
import { confirmDialog } from '../ui/dialogs.js';
import { announce } from '../ui/notifications.js';
import { createToolHeader, createStatusArea, createActionBar, alertBox, toolById } from './tool-shell.js';

const FORMATS = [
  { id: 'jpeg', title: 'JPG', description: 'Smaller files. Best for pages with photos.', type: 'image/jpeg', extension: '.jpg' },
  { id: 'png', title: 'PNG', description: 'Sharp text and lines, with no blur. Larger files.', type: 'image/png', extension: '.png' },
];
const JPEG_QUALITY = 0.92;
const MANY_PAGES = 100;

function canvasToBlob(canvas, type) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob?.type === type) resolve(blob);
      else reject(Object.assign(new Error('This browser couldn’t save the page as a picture. Try the other format.'), { code: 'encode' }));
    }, type, JPEG_QUALITY);
  });
}

export function mount({ container, client, initialFiles = [] }) {
  const tool = toolById('pdf-to-images');
  const header = createToolHeader(tool);
  let format = 'jpeg';
  let ppi = 150;
  let which = 'all';
  let plan = { pages: [], error: null };
  let controller = null;
  let exportManager = null;
  let hasResult = false;
  let downloaded = true;

  const files = createFileManager({ client, multiple: false, onChange: () => updatePlan() });
  const dropZone = createDropZone({ multiple: false, onFiles: (list) => files.add(list) });
  const listSlot = h('div');
  // Rendering happens here, not in the PDF worker, so cancelling aborts it.
  const renderer = { cancel: () => controller?.abort() };
  const actionBar = createActionBar({ label: 'Convert to images', icon: 'images', onClick: runConvert });
  const status = createStatusArea({ client: renderer, onBusyChange: render });

  // ---- Options -------------------------------------------------------------------
  const formatName = uid('image-format');
  const formatInputs = FORMATS.map((option) => h('input', { type: 'radio', name: formatName, value: option.id, checked: option.id === format }));
  const formatGroup = h('fieldset', { class: 'choice-group choice-group--row' },
    h('legend', { text: 'Image format' }),
    FORMATS.map((option, index) => h('label', { class: 'choice' },
      formatInputs[index],
      h('span', { class: 'choice__title', text: option.title }),
      h('span', { class: 'choice__desc', text: option.description }),
    )),
  );
  formatGroup.addEventListener('change', (event) => {
    format = event.target.value;
    render();
  });

  const resolutionId = uid('resolution');
  const resolutionSelect = h('select', { id: resolutionId, class: 'input', onChange: (event) => { ppi = Number(event.target.value); render(); } },
    RENDER_RESOLUTIONS.map((option) => h('option', { value: String(option.ppi), text: option.label, selected: option.ppi === ppi })));
  const resolutionField = h('div', { class: 'field' }, h('label', { class: 'field__label', for: resolutionId, text: 'Resolution' }), resolutionSelect);

  const whichName = uid('which-pages');
  const whichInputs = ['all', 'some'].map((value) => h('input', { type: 'radio', name: whichName, value, checked: value === which }));
  const rangeInputId = uid('pages');
  const hintId = `${rangeInputId}-hint`;
  const errorId = `${rangeInputId}-error`;
  const rangeInput = h('input', { id: rangeInputId, class: 'input', type: 'text', autocomplete: 'off', placeholder: 'e.g. 1, 3, 5-8', 'aria-describedby': `${hintId} ${errorId}` });
  rangeInput.setAttribute('spellcheck', 'false');
  rangeInput.addEventListener('input', updatePlan);
  const rangeHint = h('p', { class: 'field__hint', id: hintId });
  const rangeError = h('p', { class: 'field__error', id: errorId, role: 'alert' });
  const rangeField = h('div', { class: 'field' }, h('label', { class: 'field__label', for: rangeInputId, text: 'Pages to convert' }), rangeInput, rangeHint, rangeError);
  const whichGroup = h('fieldset', { class: 'choice-group choice-group--row' },
    h('legend', { text: 'Pages' }),
    h('label', { class: 'choice' }, whichInputs[0], h('span', { class: 'choice__title', text: 'All pages' })),
    h('label', { class: 'choice' }, whichInputs[1], h('span', { class: 'choice__title', text: 'Choose pages' })),
  );
  whichGroup.addEventListener('change', (event) => {
    which = event.target.value;
    updatePlan();
    if (which === 'some') rangeInput.focus();
  });

  const options = h('section', { class: 'panel stack', 'aria-label': 'Image options' },
    formatGroup,
    h('div', { class: 'option-fields' }, resolutionField),
    whichGroup,
    rangeField,
  );
  const inputSection = h('section', { class: 'tool-section' }, dropZone.element, listSlot, options, actionBar.element);
  container.append(h('div', { class: 'tool' }, header.element, inputSection, status.element));

  function updatePlan() {
    const entry = files.readyEntries[0];
    plan = { pages: [], error: null };
    rangeField.hidden = which !== 'some';
    rangeHint.textContent = `Separate pages with commas and use a dash for ranges.${entry ? ` This document has ${pluralize(entry.pageCount, 'page')}.` : ''}`;
    if (entry) {
      if (which === 'all') {
        plan.pages = Array.from({ length: entry.pageCount }, (_, index) => index + 1);
      } else if (rangeInput.value.trim()) {
        try {
          plan.pages = parsePageList(rangeInput.value, entry.pageCount);
        } catch (error) {
          plan.error = error.message;
        }
      }
    }
    rangeError.textContent = plan.error ?? '';
    rangeInput.setAttribute('aria-invalid', String(Boolean(plan.error)));
    render();
  }

  function render() {
    const busy = status.busy;
    const entry = files.entries[0];
    dropZone.element.hidden = Boolean(entry);
    listSlot.replaceChildren(entry
      ? renderFileList(files.entries, { disabled: busy, onRemove: (id) => files.remove(id), onReplace: (id, file) => files.replace(id, file), onRetry: (id) => files.retry(id) })
      : '');
    const ready = files.readyEntries[0];
    options.hidden = !ready;
    [...formatInputs, ...whichInputs, resolutionSelect, rangeInput].forEach((control) => { control.disabled = busy; });
    let text = '';
    const formatTitle = FORMATS.find((option) => option.id === format).title;
    if (ready && plan.pages.length) text = `Creates ${pluralize(plan.pages.length, `${formatTitle} image`)}, one per page.`;
    else if (ready && !plan.error) text = 'Enter the pages you want.';
    actionBar.element.hidden = !ready;
    actionBar.update({
      enabled: Boolean(ready) && !busy && !plan.error && plan.pages.length > 0,
      text,
      buttonLabel: plan.pages.length === 1 ? 'Convert to image' : 'Convert to images',
    });
  }

  // ---- Converting ------------------------------------------------------------------

  async function runConvert() {
    const entry = files.readyEntries[0];
    const pages = plan.pages.slice();
    if (!entry || !pages.length) return;
    if (pages.length > MANY_PAGES && !(await confirmDialog({
      title: `Create ${pages.length} images?`,
      message: `That’s a lot of pictures${ppi >= 300 ? ' at high resolution, which can take a while and use a lot of memory' : ''}. You’ll be able to download them together as a ZIP.`,
      confirmLabel: 'Create images',
    }))) return;
    const chosen = FORMATS.find((option) => option.id === format);
    const resolution = ppi;
    await status.run({
      phases: ['load', 'process', 'download'],
      task: async (onProgress) => {
        controller = new AbortController();
        const { signal } = controller;
        onProgress({ phase: 'load', label: 'Opening the document' });
        let preview;
        try {
          preview = await openPreview(entry.file);
        } catch {
          if (signal.aborted) throw new CancelledError();
          throw Object.assign(new Error('Foldr couldn’t open this PDF to draw its pages. If you’re offline, connect once so Foldr can finish downloading, then try again.'), { code: 'render-unavailable' });
        }
        const results = [];
        try {
          for (const [index, pageNumber] of pages.entries()) {
            if (signal.aborted) throw new CancelledError();
            onProgress({ phase: 'process', label: `Drawing page ${pageNumber} (${index + 1} of ${pages.length})`, done: index, total: pages.length });
            let rendered;
            try {
              rendered = await preview.renderAtResolution(pageNumber - 1, { ppi: resolution, signal });
            } catch (error) {
              if (signal.aborted) throw new CancelledError();
              if (/memory|allocation/i.test(error?.message ?? '')) {
                throw Object.assign(new Error('Your browser ran out of memory drawing this page. Choose a lower resolution, or close other tabs.'), { code: 'memory' });
              }
              throw Object.assign(new Error(`Page ${pageNumber} couldn’t be drawn. The PDF may be damaged or use a feature this browser can’t display.`), { code: 'render-failed' });
            }
            const { canvas, capped } = rendered;
            try {
              const blob = await canvasToBlob(canvas, chosen.type);
              results.push({ pageNumber, blob, width: canvas.width, height: canvas.height, capped });
            } finally {
              canvas.width = 0;
              canvas.height = 0;
            }
          }
        } finally {
          preview.destroy();
        }
        onProgress({ phase: 'process', label: 'Drawing pages', done: pages.length, total: pages.length });
        return results;
      },
      onSuccess: (results) => showResult(entry, results, chosen, resolution),
    });
  }

  function showResult(entry, results, chosen, resolution) {
    exportManager?.dispose();
    exportManager = createExportManager();
    const outputs = results.map((result) => exportManager.createOutput({
      blob: result.blob,
      name: pageImageName(entry.name, result.pageNumber, entry.pageCount, chosen.extension),
      extension: chosen.extension,
      extra: { meta: `Page ${result.pageNumber} · ${result.width} × ${result.height} px · ${formatBytes(result.blob.size)}` },
    }));
    const capped = results.filter((result) => result.capped).map((result) => result.pageNumber);
    const size = outputs.reduce((sum, output) => sum + output.size, 0);
    hasResult = true;
    downloaded = false;
    inputSection.hidden = true;

    const content = capped.length > 0 && alertBox({
      tone: 'info',
      message: `${capped.length === 1 ? `Page ${capped[0]} is` : `${pluralize(capped.length, 'page')} are`} too large to draw at ${resolution} ppi in a browser, so ${capped.length === 1 ? 'it was' : 'they were'} saved at the highest resolution that fits.`,
    });
    const title = outputs.length === 1 ? 'Your image is ready' : `${pluralize(outputs.length, 'image')} ready`;
    const panel = createResultPanel({
      title,
      subtitle: `${chosen.title} at ${resolution} ppi from ${entry.name} · ${formatBytes(size)}`,
      outputs,
      exportManager,
      zipName: `${entry.name.replace(/\.pdf$/i, '') || 'document'}-images`,
      content: content || null,
      onStartOver: startOver,
      startOverLabel: 'Convert another PDF',
      share: true,
      onDownloaded: () => { downloaded = true; },
    });
    const again = h('button', { type: 'button', class: 'btn btn--ghost', onClick: backToOptions }, icon('back'), 'Change settings');
    panel.element.lastElementChild.prepend(again);
    status.show(panel.element);
    panel.focus();
    announce(title);
  }

  function backToOptions() {
    exportManager?.dispose();
    exportManager = null;
    hasResult = false;
    downloaded = true;
    status.clear();
    inputSection.hidden = false;
    render();
  }

  function startOver() {
    backToOptions();
    rangeInput.value = '';
    files.clear();
    updatePlan();
  }

  updatePlan();
  if (initialFiles.length) files.add(initialFiles.slice(0, 1));

  return {
    focus: header.focus,
    onFiles: (list) => {
      if (status.busy) return;
      if (hasResult) backToOptions();
      files.add(list);
    },
    isDirty: () => status.busy || (hasResult && !downloaded),
    unmount() {
      controller?.abort();
      exportManager?.dispose();
      files.clear();
    },
  };
}
