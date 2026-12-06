// To Markdown: converts documents (PDF, Word, PowerPoint, Excel, EPUB, HTML),
// text formats (CSV, JSON, XML), images (metadata and the text in them),
// audio (tags and details) and ZIPs of any of these into Markdown, on the
// device. The result can be previewed, copied or downloaded as .md files.

import { LIMITS } from '../config.js';
import { createMarkdownConverter } from '../markdown-converter.js';
import { createExportManager } from '../export-manager.js';
import { sanitizeFilename } from '../core/filenames.js';
import { formatBytes, pluralize } from '../core/format.js';
import { DOCUMENT_ACCEPT, FORMATS, formatFromName, isConvertible } from '../core/markdown/formats.js';
import { h, uid } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { createDropZone } from '../ui/drop-zone.js';
import { createResultPanel } from '../ui/result-panel.js';
import { announce, toast } from '../ui/notifications.js';
import { createToolHeader, createStatusArea, createActionBar, alertBox, toolById } from './tool-shell.js';

// Very long results are shown in part; the download always has everything.
const PREVIEW_CHARS = 200_000;

const isCancelled = (error) => error?.code === 'cancelled';

export function mount({ container, initialFiles = [] }) {
  const tool = toolById('to-markdown');
  const header = createToolHeader(tool);
  const converter = createMarkdownConverter();

  let entries = [];
  let ocr = true;
  let exportManager = null;
  let hasResult = false;
  let downloaded = true;
  let nextId = 1;

  const dropZone = createDropZone({
    multiple: true,
    accept: DOCUMENT_ACCEPT,
    title: 'Choose files',
    hint: 'or drag and drop them here. PDF, Word, PowerPoint, Excel, EPUB, HTML, CSV, JSON, XML, text, images, audio and ZIP.',
    buttonLabel: 'Select files',
    onFiles: (list) => onFiles(list),
  });
  const listSlot = h('div');

  const ocrInput = h('input', { type: 'checkbox', checked: ocr, onChange: (event) => { ocr = event.target.checked; } });
  const ocrChoice = h('label', { class: 'choice' },
    ocrInput,
    h('span', { class: 'choice__title', text: 'Recognise text in images and scans' }),
    h('span', { class: 'choice__desc', text: 'Reads English text in photos and in scanned PDF pages. Adds a few seconds per picture or page, and the first time downloads the text recogniser (about 4.5 MB).' }),
  );
  const options = h('section', { class: 'panel stack', 'aria-label': 'Conversion options' }, ocrChoice);

  const actionBar = createActionBar({ label: 'Convert to Markdown', icon: 'markdown', onClick: runConvert });
  const status = createStatusArea({ client: converter, onBusyChange: render });
  const inputSection = h('section', { class: 'tool-section' }, dropZone.element, listSlot, options, actionBar.element);
  container.append(h('div', { class: 'tool' }, header.element, inputSection, status.element));

  // ---- Choosing files ----------------------------------------------------------------

  function onFiles(list) {
    if (status.busy) return;
    if (hasResult) backToOptions();
    const files = [...list];
    const usable = files.filter(isConvertible);
    if (usable.length < files.length) {
      const message = 'Some files aren’t a kind To Markdown can read, so they were skipped.';
      toast(usable.length ? message : 'To Markdown reads PDF, Word, PowerPoint, Excel, EPUB, HTML, CSV, JSON, XML, text, image, audio and ZIP files.', { type: usable.length ? 'info' : 'error' });
    }
    const tooLarge = usable.filter((file) => file.size > LIMITS.maxFileBytes);
    if (tooLarge.length) toast(`${tooLarge[0].name} is ${formatBytes(tooLarge[0].size)}. Foldr can read files up to ${formatBytes(LIMITS.maxFileBytes)}.`, { type: 'error' });
    const room = LIMITS.maxFiles - entries.length;
    const accepted = usable.filter((file) => file.size <= LIMITS.maxFileBytes);
    if (accepted.length > room) toast(`Foldr can convert up to ${LIMITS.maxFiles} files at once, so ${pluralize(accepted.length - Math.max(0, room), 'file')} weren’t added.`, { type: 'error' });
    const added = accepted.slice(0, Math.max(0, room)).map((file) => ({
      id: `md${nextId++}`,
      file,
      name: file.name || 'document',
      size: file.size,
      format: formatFromName(file),
    }));
    if (!added.length) return;
    entries.push(...added);
    render();
  }

  function remove(id) {
    entries = entries.filter((entry) => entry.id !== id);
    render();
  }

  function renderList(disabled) {
    if (!entries.length) return '';
    return h('ol', { class: 'file-list', 'aria-label': 'Selected files' },
      entries.map((entry) => {
        const nameId = `${entry.id}-name`;
        return h('li', { class: 'file-item' },
          h('span', { class: 'file-item__index', 'aria-hidden': 'true' }, icon('file', { size: 16 })),
          h('div', { class: 'file-item__body' },
            h('p', { class: 'file-item__name', id: nameId, title: entry.name, text: entry.name }),
            h('p', { class: 'file-item__meta' }, h('span', { text: `${FORMATS[entry.format]?.label ?? 'File'} · ${formatBytes(entry.size)}` })),
          ),
          h('div', { class: 'file-item__actions' },
            h('button', { type: 'button', class: 'icon-btn icon-btn--danger', 'aria-label': 'Remove file', title: 'Remove', 'aria-describedby': nameId, disabled, onClick: () => remove(entry.id) }, icon('trash')),
          ),
        );
      }));
  }

  function render() {
    const busy = status.busy;
    const count = entries.length;
    dropZone.setCompact(count > 0);
    dropZone.setDisabled(busy);
    listSlot.replaceChildren(renderList(busy));
    // Text recognition only matters for pictures, PDFs (which may be scans) and archives.
    options.hidden = !entries.some((entry) => ['image', 'pdf', 'zip'].includes(entry.format));
    ocrInput.disabled = busy;
    actionBar.element.hidden = count === 0;
    const total = entries.reduce((sum, entry) => sum + entry.size, 0);
    actionBar.update({ enabled: count > 0 && !busy, text: count ? `${pluralize(count, 'file')} · ${formatBytes(total)}` : '' });
  }

  // ---- Converting -------------------------------------------------------------------

  async function runConvert() {
    const list = entries.slice();
    if (!list.length) return;
    const useOcr = ocr && !options.hidden;
    await status.run({
      phases: ['process', 'download'],
      task: async (onProgress) => {
        const results = [];
        for (const [index, entry] of list.entries()) {
          const prefix = list.length > 1 ? `File ${index + 1} of ${list.length}: ` : '';
          onProgress({ phase: 'process', label: `${prefix}Converting ${entry.name}`, done: index, total: list.length });
          try {
            const outcome = await converter.convert(entry.file, {
              ocr: useOcr,
              onProgress: ({ label, done, total }) => {
                // Progress within a file moves the bar between this file and the next.
                const fraction = Number.isFinite(done) && total ? done / total : 0;
                onProgress({ phase: 'process', label: `${prefix}${label}`, done: index + fraction, total: list.length });
              },
            });
            results.push({ entry, outcome });
          } catch (error) {
            if (isCancelled(error)) throw error;
            if (!error?.code) console.error('Foldr: conversion failed:', error?.name, error?.message);
            results.push({ entry, error: error?.code && error.message ? error.message : 'This file couldn’t be converted.' });
          }
        }
        onProgress({ phase: 'process', label: 'Converting', done: list.length, total: list.length });
        return results;
      },
      onSuccess: showResult,
    });
  }

  function createPreview(outputs) {
    const textId = uid('md-preview');
    const pre = h('pre', { class: 'md-preview', id: textId, tabIndex: 0, 'aria-label': 'Markdown preview' });
    const note = h('p', { class: 'muted small', hidden: true });
    let current = outputs[0];
    const show = (output) => {
      current = output;
      const long = output.markdown.length > PREVIEW_CHARS;
      pre.textContent = long ? `${output.markdown.slice(0, PREVIEW_CHARS)}…` : output.markdown;
      note.hidden = !long;
      note.textContent = long ? `The preview shows the first ${PREVIEW_CHARS.toLocaleString('en')} characters. Copy or download the file for all of it.` : '';
      pre.scrollTop = 0;
    };
    const copyButton = h('button', {
      type: 'button',
      class: 'btn btn--secondary',
      'aria-controls': textId,
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(current.markdown);
          downloaded = true;
          toast('Markdown copied to the clipboard.', { type: 'success' });
          announce('Markdown copied');
        } catch {
          toast('The Markdown couldn’t be copied. Select the text in the preview and copy it, or download the file.', { type: 'error' });
        }
      },
    }, icon('copy'), 'Copy Markdown');
    let picker = null;
    if (outputs.length > 1) {
      const pickerId = uid('md-file');
      const select = h('select', { id: pickerId, class: 'input', onChange: (event) => show(outputs[Number(event.target.value)]) },
        outputs.map((output, index) => h('option', { value: String(index), text: output.sourceName })));
      picker = h('div', { class: 'field md-preview__picker' }, h('label', { class: 'field__label', for: pickerId, text: 'File to preview' }), select);
    }
    show(current);
    return h('div', { class: 'stack md-preview__wrap' },
      h('div', { class: 'md-preview__toolbar' }, picker ?? h('h3', { class: 'md-preview__title', text: 'Preview' }), copyButton),
      pre,
      note,
    );
  }

  function showResult(results) {
    exportManager?.dispose();
    exportManager = createExportManager();
    const succeeded = results.filter((result) => result.outcome);
    const failed = results.filter((result) => result.error);
    const outputs = succeeded.map(({ entry, outcome }) => {
      const markdown = outcome.markdown.trim() ? outcome.markdown : '';
      const output = exportManager.createOutput({
        blob: new Blob([markdown || '\n'], { type: 'text/markdown;charset=utf-8' }),
        name: sanitizeFilename(`${entry.name.replace(/\.[^.]+$/, '')}.md`, { extension: '.md', fallback: 'document' }),
        extension: '.md',
        extra: {
          markdown,
          sourceName: entry.name,
          location: outcome.location,
          notes: outcome.notes,
        },
      });
      const words = markdown.split(/\s+/).filter(Boolean).length;
      output.meta = `${FORMATS[entry.format]?.label ?? 'File'} → Markdown · ${pluralize(words, 'word')} · ${formatBytes(output.size)}`;
      return output;
    });
    hasResult = true;
    downloaded = outputs.length === 0;

    const failures = failed.length > 0 && alertBox({
      tone: outputs.length ? 'warning' : 'error',
      title: `${pluralize(failed.length, 'file')} couldn’t be converted`,
      message: failed.map(({ entry, error }) => `${entry.name}: ${error}`).join(' '),
    });
    const backButton = h('button', { type: 'button', class: 'btn btn--ghost', onClick: backToOptions }, icon('back'), 'Back to files');
    inputSection.hidden = true;

    if (!outputs.length) {
      status.show(h('section', { class: 'panel stack' }, failures, h('div', { class: 'cluster' }, backButton)));
      announce('No files could be converted.');
      return;
    }

    const located = outputs.filter((output) => output.location);
    const notes = outputs.flatMap((output) => output.notes.map((text) => (outputs.length > 1 ? `${output.sourceName}: ${text}` : text)));
    const content = h('div', { class: 'stack' },
      located.length > 0 && alertBox({
        tone: 'warning',
        title: 'Includes GPS location',
        message: `The Markdown for ${located.length === 1 ? located[0].sourceName : pluralize(located.length, 'file')} includes where the photo was taken. Remove the Location line before sharing it if you’d rather not say.`,
      }),
      notes.length > 0 && alertBox({ tone: 'info', message: notes.join(' ') }),
      failures,
      createPreview(outputs),
    );

    const title = outputs.length === 1 ? 'Your Markdown is ready' : `${pluralize(outputs.length, 'file')} converted to Markdown`;
    const panel = createResultPanel({
      title,
      subtitle: outputs.length === 1 ? outputs[0].sourceName : `${pluralize(outputs.length, 'Markdown file')}`,
      outputs,
      exportManager,
      zipName: 'markdown',
      content,
      onStartOver: startOver,
      startOverLabel: 'Convert other files',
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
    hasResult = false;
    downloaded = true;
    status.clear();
    inputSection.hidden = false;
    render();
  }

  function startOver() {
    backToOptions();
    entries = [];
    render();
  }

  render();
  if (initialFiles.length) onFiles(initialFiles);

  return {
    focus: header.focus,
    onFiles,
    isDirty: () => status.busy || (hasResult && !downloaded),
    unmount() {
      converter.cancel();
      exportManager?.dispose();
      entries = [];
    },
  };
}
