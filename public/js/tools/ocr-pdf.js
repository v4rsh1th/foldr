// Make PDF Searchable: recognises the English text on scanned pages of a PDF
// and lays it over them as invisible text, so it can be searched, selected
// and copied. Pages that already have text are left alone, and nothing about
// how any page looks changes.
//
// Pages are drawn upright with PDF.js and read by Tesseract (see
// text-recognizer.js) while the next page is drawn; the PDF worker then
// adds the text layers to the original file.

import { OCR_PDF } from '../config.js';
import { createFileManager } from '../file-manager.js';
import { createExportManager } from '../export-manager.js';
import { openPreview } from '../pdf-renderer.js';
import { createTextRecognizer } from '../text-recognizer.js';
import { CancelledError } from '../worker-client.js';
import { describePages, pageNeedsText, searchableName } from '../core/ocr-pdf.js';
import { sanitizeFilename } from '../core/filenames.js';
import { formatBytes, pluralize } from '../core/format.js';
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { createDropZone } from '../ui/drop-zone.js';
import { renderFileList } from '../ui/file-list.js';
import { createResultPanel } from '../ui/result-panel.js';
import { announce } from '../ui/notifications.js';
import { createToolHeader, createStatusArea, createActionBar, alertBox, toolById } from './tool-shell.js';

const failure = (code, message) => Object.assign(new Error(message), { code });

export function mount({ container, client, initialFiles = [] }) {
  const tool = toolById('ocr-pdf');
  const header = createToolHeader(tool);
  const recognizer = createTextRecognizer();
  let controller = null;
  let exportManager = null;
  let hasResult = false;
  let downloaded = true;

  const files = createFileManager({ client, multiple: false, onChange: () => render() });
  const dropZone = createDropZone({ multiple: false, onFiles: (list) => files.add(list) });
  const listSlot = h('div');
  // Cancelling stops drawing, recognition and writing, whichever is running.
  const workers = { cancel: () => { controller?.abort(); recognizer.cancel(); client.cancel(); } };
  const actionBar = createActionBar({ label: 'Make searchable', icon: 'search', onClick: runOcr });
  const status = createStatusArea({ client: workers, onBusyChange: render });
  const about = alertBox({
    tone: 'info',
    message: 'Foldr reads English text on pages that are pictures, such as scans and photos, and adds it as invisible text over each page. Pages look exactly the same. Pages that already have text are left as they are. It takes a few seconds per page, and the first time downloads the text recogniser (about 4.5 MB).',
  });
  const inputSection = h('section', { class: 'tool-section' }, dropZone.element, listSlot, about, actionBar.element);
  container.append(h('div', { class: 'tool' }, header.element, inputSection, status.element));

  function render() {
    const busy = status.busy;
    const entry = files.entries[0];
    dropZone.element.hidden = Boolean(entry);
    listSlot.replaceChildren(entry
      ? renderFileList(files.entries, { disabled: busy, onRemove: (id) => files.remove(id), onReplace: (id, file) => files.replace(id, file), onRetry: (id) => files.retry(id) })
      : '');
    const ready = files.readyEntries[0];
    about.hidden = !entry;
    actionBar.element.hidden = !ready;
    actionBar.update({
      enabled: Boolean(ready) && !busy,
      text: ready ? `${pluralize(ready.pageCount, 'page')} · ${formatBytes(ready.size)}` : '',
    });
  }

  // ---- Recognising ------------------------------------------------------------------

  /** Draws `pageIndex` upright and starts reading it; resolves to its text layer. */
  async function readPage(preview, pageIndex, signal) {
    let rendered;
    try {
      rendered = await preview.renderAtResolution(pageIndex, { ppi: OCR_PDF.ppi, maxSide: OCR_PDF.maxSide, signal });
    } catch (error) {
      if (signal.aborted) throw new CancelledError();
      if (/memory|allocation/i.test(error?.message ?? '')) throw failure('memory', 'Your browser ran out of memory drawing a page. Close other tabs and try again.');
      throw failure('render-failed', `Page ${pageIndex + 1} couldn’t be drawn. The PDF may be damaged or use a feature this browser can’t display.`);
    }
    const { canvas } = rendered;
    const release = () => { canvas.width = 0; canvas.height = 0; };
    return recognizer.recognize(canvas).then((bytes) => { release(); return { pageIndex, bytes }; }, (error) => { release(); throw error; });
  }

  async function runOcr() {
    const entry = files.readyEntries[0];
    if (!entry) return;
    await status.run({
      phases: ['load', 'ocr', 'write', 'verify'],
      task: async (onProgress) => {
        controller = new AbortController();
        const { signal } = controller;
        onProgress({ phase: 'load', label: 'Looking for pages without text' });
        let preview;
        try {
          preview = await openPreview(entry.file);
        } catch {
          if (signal.aborted) throw new CancelledError();
          throw failure('render-unavailable', 'Foldr couldn’t open this PDF to read its pages. If you’re offline, connect once so Foldr can finish downloading, then try again.');
        }
        const layers = [];
        const scanned = [];
        try {
          for (let index = 0; index < preview.numPages; index += 1) {
            if (signal.aborted) throw new CancelledError();
            onProgress({ phase: 'load', label: `Looking for pages without text (${index + 1} of ${preview.numPages})`, done: index, total: preview.numPages });
            const page = await preview.doc.getPage(index + 1);
            const { items } = await page.getTextContent();
            page.cleanup();
            if (pageNeedsText(items)) scanned.push(index);
          }
          if (!scanned.length) return { alreadySearchable: true };

          // Each page is drawn while the one before it is being read.
          let reading = null;
          for (const [position, pageIndex] of scanned.entries()) {
            onProgress({ phase: 'ocr', label: `Recognising text on page ${pageIndex + 1} (${position + 1} of ${scanned.length})`, done: position, total: scanned.length });
            const next = readPage(preview, pageIndex, signal);
            // Keep a rejection from going unhandled while the previous page finishes.
            next.catch(() => {});
            if (reading) layers.push(await reading);
            reading = next;
          }
          layers.push(await reading);
        } finally {
          preview.destroy();
        }
        recognizer.cancel();
        onProgress({ phase: 'write', label: 'Adding the text to the PDF' });
        const bytes = await entry.file.arrayBuffer();
        const output = await client.request('addText', { bytes, layers }, {
          transfer: [bytes, ...layers.map((layer) => layer.bytes)],
          onProgress,
        });
        return { ...output, scanned };
      },
      onSuccess: (result) => showResult(entry, result),
    });
  }

  function showResult(entry, result) {
    const backButton = h('button', { type: 'button', class: 'btn btn--ghost', onClick: backToOptions }, icon('back'), 'Back');
    const startOverButton = h('button', { type: 'button', class: 'btn btn--ghost', onClick: startOver }, icon('undo'), 'Choose another PDF');
    if (result.alreadySearchable) {
      status.show(h('section', { class: 'panel stack' },
        alertBox({ tone: 'success', title: 'This PDF is already searchable', message: 'Every page already has text you can search and copy, so there was nothing to add.' }),
        h('div', { class: 'cluster' }, startOverButton),
      ));
      announce('This PDF is already searchable');
      return;
    }
    exportManager?.dispose();
    exportManager = createExportManager();
    const output = exportManager.createOutput({ buffer: result.buffer, name: sanitizeFilename(searchableName(entry.name)), pageCount: result.pageCount });
    const read = result.scanned.length;
    const skipped = result.pageCount - read;
    hasResult = true;
    downloaded = false;
    inputSection.hidden = true;
    const pages = read === result.pageCount
      ? `Text was recognised on ${{ 1: 'the page', 2: 'both pages' }[read] ?? `all ${read} pages`}.`
      : `Text was recognised on ${pluralize(read, 'page')} (${describePages(result.scanned)}). The other ${pluralize(skipped, 'page')} already had text and ${skipped === 1 ? 'was' : 'were'} left as ${skipped === 1 ? 'it was' : 'they were'}.`;
    const panel = createResultPanel({
      title: 'Your PDF is searchable',
      subtitle: `${entry.name} · ${formatBytes(entry.size)} → ${formatBytes(output.size)}`,
      outputs: [output],
      exportManager,
      content: alertBox({ tone: 'info', message: `${pages} Recognition can make mistakes, especially with handwriting, small print or poor scans, so check anything important.` }),
      onStartOver: startOver,
      startOverLabel: 'Choose another PDF',
      share: true,
      onDownloaded: () => { downloaded = true; },
    });
    panel.element.lastElementChild.prepend(backButton);
    status.show(panel.element);
    panel.focus();
    announce('Your PDF is searchable');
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
    files.clear();
    render();
  }

  render();
  if (initialFiles.length) files.add(initialFiles.slice(0, 1));

  return {
    focus: header.focus,
    onFiles: (list) => {
      if (status.busy) return;
      if (hasResult || status.element.childElementCount) backToOptions();
      files.add(list);
    },
    isDirty: () => status.busy || (hasResult && !downloaded),
    unmount() {
      controller?.abort();
      recognizer.cancel();
      exportManager?.dispose();
      files.clear();
    },
  };
}

