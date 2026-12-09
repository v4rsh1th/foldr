// Images to PDF: puts photos and pictures into a PDF, one per page, in the
// order the user chooses. JPEGs and PNGs go in exactly as they are; other
// formats (HEIC, WebP, GIF, BMP…) are converted on the device first.

import { LIMITS } from '../config.js';
import { PdfWorkerClient } from '../worker-client.js';
import { createExportManager } from '../export-manager.js';
import { formatBytes, pluralize } from '../core/format.js';
import { IMAGE_ACCEPT, imageTypeOf } from '../core/image-compress.js';
import { imagesPdfName, isPdfImage } from '../core/image-pdf.js';
import { h, uid } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { createDropZone } from '../ui/drop-zone.js';
import { createResultPanel } from '../ui/result-panel.js';
import { announce, toast } from '../ui/notifications.js';
import { createToolHeader, createStatusArea, createActionBar, alertBox, toolById } from './tool-shell.js';

const PAGE_SIZES = [
  { id: 'image', label: 'Same as the image' },
  { id: 'a4', label: 'A4' },
  { id: 'letter', label: 'US Letter' },
];

const MARGINS = [
  { id: 'none', label: 'No margin' },
  { id: 'small', label: 'Small (¼ inch)' },
  { id: 'large', label: 'Large (½ inch)' },
];

const isCancelled = (error) => error?.code === 'cancelled';

export function mount({ container, client, initialFiles = [] }) {
  const tool = toolById('images-to-pdf');
  const header = createToolHeader(tool);
  const imageClient = new PdfWorkerClient(new URL('../workers/image-worker.js', import.meta.url), { name: 'foldr-images' });
  // Cancelling stops whichever worker is busy.
  const clients = { cancel: () => { imageClient.cancel(); client.cancel(); } };
  const supported = typeof OffscreenCanvas === 'function';

  let entries = [];
  let pageSize = 'image';
  let margin = 'none';
  let separate = false;
  let exportManager = null;
  let hasResult = false;
  let downloaded = true;
  let nextId = 1;

  const notice = h('div', { class: 'stack' });
  const dropZone = createDropZone({
    multiple: true,
    accept: IMAGE_ACCEPT,
    title: 'Choose images',
    hint: 'or drag and drop them here. JPEG, PNG, HEIC, WebP, GIF and other pictures.',
    buttonLabel: 'Select images',
    onFiles: (list) => onFiles(list),
  });
  const listSlot = h('div');

  const select = (label, choices, value, onChange) => {
    const id = uid('pdf-select');
    const element = h('select', { id, class: 'input', onChange: (event) => { onChange(event.target.value); render(); } },
      choices.map((choice) => h('option', { value: choice.id, text: choice.label, selected: choice.id === value })));
    return { element, field: h('div', { class: 'field' }, h('label', { class: 'field__label', for: id, text: label }), element) };
  };
  const sizeSelect = select('Page size', PAGE_SIZES, pageSize, (value) => { pageSize = value; });
  const marginSelect = select('Margin', MARGINS, margin, (value) => { margin = value; });
  const separateInput = h('input', { type: 'checkbox', checked: separate, onChange: (event) => { separate = event.target.checked; render(); } });
  const separateChoice = h('label', { class: 'choice' },
    separateInput,
    h('span', { class: 'choice__title', text: 'Make a separate PDF for each image' }),
    h('span', { class: 'choice__desc', text: 'Otherwise every image becomes a page of one PDF, in the order shown.' }),
  );
  const optionNotice = h('div', { class: 'stack' });
  const options = h('section', { class: 'panel stack', 'aria-label': 'PDF options' },
    h('div', { class: 'option-fields' }, sizeSelect.field, marginSelect.field),
    separateChoice,
    optionNotice,
  );

  const actionBar = createActionBar({ label: 'Convert to PDF', icon: 'fileImage', onClick: runConvert });
  const status = createStatusArea({ client: clients, onBusyChange: render });
  const inputSection = h('section', { class: 'tool-section' }, notice, dropZone.element, listSlot, options, actionBar.element);
  container.append(h('div', { class: 'tool' }, header.element, inputSection, status.element));

  // ---- Choosing images -------------------------------------------------------

  function onFiles(list) {
    if (status.busy) return;
    if (hasResult) backToOptions();
    const files = [...list];
    const images = files.filter(isPdfImage);
    if (images.length < files.length) {
      toast(images.length
        ? 'Only pictures can go into the PDF (not SVG or TIFF files), so the other files were skipped.'
        : 'Choose JPEG, PNG, HEIC, WebP, GIF or BMP images. To turn a PDF into pictures, use PDF to Images.', { type: images.length ? 'info' : 'error' });
    }
    const room = LIMITS.maxFiles - entries.length;
    if (images.length > room) {
      toast(`Foldr can put up to ${LIMITS.maxFiles} images into a PDF at once, so ${pluralize(images.length - Math.max(0, room), 'image')} weren’t added.`, { type: 'error' });
    }
    const added = images.slice(0, Math.max(0, room)).map((file) => ({
      id: `p${nextId++}`,
      file,
      name: file.name || 'image',
      size: file.size,
      type: imageTypeOf(file),
      thumbUrl: URL.createObjectURL(file),
    }));
    if (!added.length) return;
    entries.push(...added);
    render();
  }

  function remove(id) {
    const entry = entries.find((item) => item.id === id);
    if (!entry) return;
    URL.revokeObjectURL(entry.thumbUrl);
    entries = entries.filter((item) => item !== entry);
    render();
  }

  function move(id, delta) {
    const index = entries.findIndex((entry) => entry.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= entries.length) return;
    [entries[index], entries[target]] = [entries[target], entries[index]];
    render();
    // Keep focus on the same button as the image moves, so it can be moved again.
    const label = delta < 0 ? 'Move up' : 'Move down';
    const button = listSlot.querySelector(`[aria-describedby="${id}-name"][aria-label="${label}"]`);
    (button && !button.disabled ? button : listSlot.querySelector(`[aria-describedby="${id}-name"]`))?.focus();
    announce(`${entries[target].name} moved to position ${target + 1} of ${entries.length}`);
  }

  function clearEntries() {
    entries.forEach((entry) => URL.revokeObjectURL(entry.thumbUrl));
    entries = [];
  }

  function renderList(disabled) {
    if (!entries.length) return '';
    return h('ol', { class: 'file-list', 'aria-label': 'Selected images, in page order' },
      entries.map((entry, index) => {
        const nameId = `${entry.id}-name`;
        return h('li', { class: 'file-item' },
          h('img', { class: 'file-item__thumb', src: entry.thumbUrl, alt: '', loading: 'lazy', decoding: 'async' }),
          h('div', { class: 'file-item__body' },
            h('p', { class: 'file-item__name', id: nameId, title: entry.name, text: entry.name }),
            h('p', { class: 'file-item__meta' }, h('span', { text: `${separate ? 'Image' : 'Page'} ${index + 1} · ${formatBytes(entry.size)}` })),
          ),
          h('div', { class: 'file-item__actions' },
            h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Move up', 'aria-describedby': nameId, disabled: disabled || index === 0, onClick: () => move(entry.id, -1) }, icon('arrowUp')),
            h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Move down', 'aria-describedby': nameId, disabled: disabled || index === entries.length - 1, onClick: () => move(entry.id, 1) }, icon('arrowDown')),
            h('button', { type: 'button', class: 'icon-btn icon-btn--danger', 'aria-label': 'Remove image', title: 'Remove', 'aria-describedby': nameId, disabled, onClick: () => remove(entry.id) }, icon('trash')),
          ),
        );
      }));
  }

  function render() {
    const busy = status.busy;
    const count = entries.length;
    dropZone.setCompact(count > 0);
    dropZone.setDisabled(busy || !supported);
    listSlot.replaceChildren(renderList(busy));
    options.hidden = count === 0;
    sizeSelect.element.disabled = busy;
    marginSelect.element.disabled = busy;
    marginSelect.field.hidden = pageSize === 'image';
    separateInput.disabled = busy;
    separateChoice.hidden = count < 2;

    const notices = [];
    if (entries.some((entry) => entry.type === 'image/gif')) {
      notices.push(alertBox({ tone: 'info', message: 'A PDF can’t hold an animation, so only the first frame of each GIF is used.' }));
    }
    optionNotice.replaceChildren(...notices);

    actionBar.element.hidden = count === 0;
    const total = entries.reduce((sum, entry) => sum + entry.size, 0);
    const outputs = separate && count > 1;
    actionBar.update({
      enabled: count > 0 && !busy && supported,
      text: count ? `${pluralize(count, 'image')} · ${formatBytes(total)}` : '',
      buttonLabel: outputs ? `Convert to ${count} PDFs` : 'Convert to PDF',
    });
  }

  // ---- Converting ---------------------------------------------------------------

  async function runConvert() {
    const list = entries.slice();
    if (!list.length) return;
    const chosen = { pageSize, margin: pageSize === 'image' ? 'none' : margin };
    const split = separate && list.length > 1;
    await status.run({
      phases: ['process', 'write', 'verify', 'download'],
      task: async (onProgress) => {
        const prepared = [];
        for (const [index, entry] of list.entries()) {
          onProgress({ phase: 'process', label: `Preparing image ${index + 1} of ${list.length}`, done: index, total: list.length });
          try {
            const image = await imageClient.request('preparePdfImage', { blob: entry.file });
            prepared.push({ ...image, name: entry.name });
          } catch (error) {
            if (isCancelled(error)) throw error;
            const reason = error?.code ? error.message : 'It couldn’t be opened.';
            const failure = new Error(`“${entry.name}”: ${reason} Remove it and try again.`);
            failure.code = 'image-failed';
            throw failure;
          }
        }
        const groups = split ? prepared.map((image) => [image]) : [prepared];
        const results = [];
        for (const [index, group] of groups.entries()) {
          const names = group.map((image) => image.name);
          const prefix = groups.length > 1 ? `PDF ${index + 1} of ${groups.length}: ` : '';
          const output = await client.request('imagesToPdf', {
            images: group,
            ...chosen,
            title: names.length === 1 ? imagesPdfName(names).replace(/\.pdf$/i, '') : undefined,
          }, {
            transfer: group.map((image) => image.bytes),
            onProgress: (info) => onProgress({ ...info, label: `${prefix}${info.label}` }),
          });
          results.push({ ...output, name: imagesPdfName(names), converted: group.filter((image) => image.converted).length });
        }
        return results;
      },
      onSuccess: showResult,
    });
  }

  function showResult(results) {
    exportManager?.dispose();
    exportManager = createExportManager();
    const outputs = results.map((result) => exportManager.createOutput({ buffer: result.buffer, name: result.name, pageCount: result.pageCount }));
    const converted = results.reduce((sum, result) => sum + result.converted, 0);
    const pages = results.reduce((sum, result) => sum + result.pageCount, 0);
    const size = outputs.reduce((sum, output) => sum + output.size, 0);
    hasResult = true;
    downloaded = false;
    inputSection.hidden = true;

    const backButton = h('button', { type: 'button', class: 'btn btn--ghost', onClick: backToOptions }, icon('back'), 'Change images or settings');
    const asIs = pages - converted;
    const content = converted > 0 && alertBox({
      tone: 'info',
      message: `${pluralize(converted, 'image')} ${converted === 1 ? 'was' : 'were'} converted to high-quality JPEG or PNG first, the formats a PDF can hold, and turned upright where needed.${asIs ? ` The other ${pluralize(asIs, 'image')} went in exactly as ${asIs === 1 ? 'it was' : 'they were'}.` : ''}`,
    });
    const title = outputs.length === 1 ? 'Your PDF is ready' : `${pluralize(outputs.length, 'PDF')} ready`;
    const panel = createResultPanel({
      title,
      subtitle: `${pluralize(pages, 'page')} · ${formatBytes(size)}`,
      outputs,
      exportManager,
      zipName: 'images-pdfs',
      content: content || null,
      onStartOver: startOver,
      startOverLabel: 'Convert other images',
      share: true,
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
    clearEntries();
    render();
  }

  if (!supported) {
    notice.replaceChildren(alertBox({ tone: 'error', title: 'Images to PDF isn’t supported in this browser', message: 'Update your browser, or use a recent version of Chrome, Edge, Firefox or Safari.' }));
  }
  render();
  if (initialFiles.length) onFiles(initialFiles);

  return {
    focus: header.focus,
    onFiles,
    isDirty: () => status.busy || (hasResult && !downloaded),
    unmount() {
      imageClient.cancel();
      exportManager?.dispose();
      clearEntries();
    },
  };
}
