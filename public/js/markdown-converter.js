// To Markdown's coordinator. Most formats are converted in the markdown
// worker; the rest need the main thread: PDFs are read with PDF.js (which
// runs its own worker), text in images and scanned pages is recognised with
// Tesseract (also driven from here), audio length comes from a media element,
// and ZIPs are opened here so each file inside goes to the right converter.

import { MARKDOWN } from './config.js';
import { PdfWorkerClient, CancelledError } from './worker-client.js';
import { openPreview } from './pdf-renderer.js';
import { createTextRecognizer } from './text-recognizer.js';
import { readZip } from './core/unzip.js';
import { detectFormat, formatFromName, FORMATS } from './core/markdown/formats.js';
import { pdfPagesToMarkdown, pageNeedsOcr } from './core/markdown/pdf.js';
import { imageToMarkdown, audioToMarkdown } from './core/markdown/media.js';
import { ConversionError, heading, tidy, blocks, escapeText } from './core/markdown/common.js';

// Images Tesseract can read: browsers decode these, unlike HEIC in most of them.
const OCR_IMAGE = /\.(jpe?g|png|webp|gif|bmp)$/i;

const mimeFor = (name) => ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime' })[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()] ?? '';

/** Shifts every heading down so a converted file fits under its own heading in a ZIP's Markdown. */
export function demoteHeadings(markdown, levels) {
  let fenced = false;
  return markdown.split('\n').map((line) => {
    if (/^\s*(`{3,}|~{3,})/.test(line)) fenced = !fenced;
    if (fenced) return line;
    return line.replace(/^(#{1,6}) /, (match, hashes) => `${'#'.repeat(Math.min(6, hashes.length + levels))} `);
  }).join('\n');
}

/** The exact ArrayBuffer for a Uint8Array, copied if it's a view into a larger one, so it can be transferred. */
function ownBuffer(bytes) {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
}

function probeDuration(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const media = document.createElement('audio');
    media.preload = 'metadata';
    const done = (value) => {
      clearTimeout(timer);
      media.removeAttribute('src');
      media.load();
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(value) ? value : undefined);
    };
    const timer = setTimeout(() => done(undefined), MARKDOWN.probeTimeoutMs);
    media.addEventListener('loadedmetadata', () => done(media.duration), { once: true });
    media.addEventListener('error', () => done(undefined), { once: true });
    media.src = url;
  });
}

/**
 * Creates a converter. `convert(file, { ocr, onProgress })` resolves to
 * { markdown, title, location, notes }: `location` is true when GPS
 * coordinates were written into the Markdown, `notes` lists anything the
 * user should know (pages that couldn't be read, files skipped in a ZIP).
 * `cancel()` stops everything in flight.
 */
export function createMarkdownConverter() {
  const worker = new PdfWorkerClient(new URL('./workers/markdown-worker.js', import.meta.url), { name: 'foldr-markdown' });
  const recognizer = createTextRecognizer();
  const openDocuments = new Set();
  let cancelled = false;

  const checkCancelled = () => {
    if (cancelled) throw new CancelledError();
  };

  async function recognize(image, notes, what) {
    try {
      return await recognizer.recognizeText(image);
    } catch (error) {
      if (error?.code === 'cancelled') throw error;
      notes.add(error?.stage === 'start'
        ? 'Text recognition couldn’t start, so text in pictures was left out. If you’re offline, connect once so Foldr can download it.'
        : `Text couldn’t be read from ${what}. The picture may be damaged.`);
      return null;
    }
  }

  async function convertPdf(bytes, { ocr, onProgress, notes }) {
    let preview;
    try {
      preview = await openPreview(new Blob([bytes], { type: 'application/pdf' }));
    } catch {
      throw new ConversionError('pdf', 'This PDF couldn’t be opened. It may be password-protected or damaged.');
    }
    openDocuments.add(preview);
    try {
      const pages = [];
      let ocrPages = 0;
      let skippedOcr = 0;
      const total = preview.numPages;
      for (let index = 0; index < total; index += 1) {
        checkCancelled();
        onProgress?.({ label: `Reading page ${index + 1} of ${total}`, done: index, total });
        const page = await preview.doc.getPage(index + 1);
        const content = await page.getTextContent();
        page.cleanup();
        if (pageNeedsOcr(content.items)) {
          if (ocr && ocrPages < MARKDOWN.maxOcrPages) {
            ocrPages += 1;
            onProgress?.({ label: `Recognising text on page ${index + 1} of ${total}`, done: index, total });
            const canvas = await preview.renderPage(index, { maxSide: MARKDOWN.ocrPageSide });
            const text = await recognize(canvas, notes, `page ${index + 1}`);
            canvas.width = 0;
            canvas.height = 0;
            if (text !== null) {
              pages.push({ ocrText: text });
              continue;
            }
          } else if (ocr) {
            skippedOcr += 1;
          }
        }
        pages.push({ items: content.items, styles: content.styles });
      }
      const markdown = pdfPagesToMarkdown(pages);
      if (skippedOcr) notes.add(`Text recognition stops after ${MARKDOWN.maxOcrPages} scanned pages, so ${skippedOcr} more ${skippedOcr === 1 ? 'page was' : 'pages were'} left out.`);
      if (!markdown.trim()) {
        notes.add(ocr
          ? 'No text was found in this PDF.'
          : 'This PDF has no text layer, so it’s probably scanned. Turn on “Recognise text in images and scans” to read it.');
      }
      return { markdown, title: '' };
    } finally {
      openDocuments.delete(preview);
      preview.destroy();
    }
  }

  async function convertImage(name, bytes, { ocr, onProgress, notes }) {
    let ocrText;
    if (ocr && OCR_IMAGE.test(name)) {
      onProgress?.({ label: `Recognising text in ${name}` });
      const text = await recognize(new Blob([bytes]), notes, name);
      if (text !== null) ocrText = text;
    } else if (ocr) {
      notes.add('Text recognition works on JPEG, PNG, WebP, GIF and BMP images; for other images only the metadata was included.');
    }
    const { markdown, location } = imageToMarkdown(bytes, { name, ocrText });
    return { markdown, title: '', location };
  }

  async function convertAudio(name, bytes) {
    const duration = await probeDuration(new Blob([bytes], { type: mimeFor(name) }));
    return { markdown: audioToMarkdown(bytes, { name, duration }).markdown, title: '' };
  }

  async function convertZip(name, bytes, options, depth) {
    let entries;
    try {
      entries = readZip(bytes, { maxEntries: 65_535, maxTotalBytes: MARKDOWN.maxUnzippedBytes });
    } catch (error) {
      throw new ConversionError(error?.code ?? 'damaged', error?.message ?? 'This archive couldn’t be opened.');
    }
    const files = entries.filter((entry) => !entry.directory
      && !/(^|\/)(__MACOSX|\.[^/]*)(\/|$)/.test(entry.name)
      && !/(^|\/)(Thumbs\.db|desktop\.ini)$/i.test(entry.name));
    if (files.length > MARKDOWN.maxZipEntries) {
      options.notes.add(`Only the first ${MARKDOWN.maxZipEntries} files in the archive were converted.`);
    }
    const sections = [];
    const skipped = [];
    let location = false;
    const list = files.slice(0, MARKDOWN.maxZipEntries);
    for (const [index, entry] of list.entries()) {
      checkCancelled();
      const entryName = entry.name.split('/').pop();
      options.onProgress?.({ label: `Converting ${entryName} (${index + 1} of ${list.length})`, done: index, total: list.length });
      if (!formatFromName({ name: entryName }) && entry.size === 0) continue;
      try {
        if (depth >= MARKDOWN.maxZipDepth && formatFromName({ name: entryName }) === 'zip') throw new ConversionError('nested', 'ZIPs nested this deep aren’t opened.');
        const result = await convertBytes(entryName, '', await entry.read(), { ...options, onProgress: null }, depth + 1);
        location ||= result.location;
        sections.push(blocks(heading(2, escapeText(entry.name)), demoteHeadings(result.markdown, 2).trim() || '*Nothing to convert in this file.*'));
      } catch (error) {
        if (error?.code === 'cancelled') throw error;
        skipped.push({ name: entry.name, reason: error?.code === 'unsupported' ? 'not a format To Markdown can read' : (error?.message ?? 'couldn’t be converted') });
      }
    }
    const skippedList = skipped.length
      ? `${heading(2, 'Skipped files')}\n\n${skipped.map(({ name: file, reason }) => `- ${escapeText(file)}: ${escapeText(reason.replace(/\.$/, ''))}`).join('\n')}`
      : '';
    if (!files.length) options.notes.add('This archive is empty.');
    return { markdown: tidy(blocks(heading(1, escapeText(name)), sections, skippedList)), title: '', location, skipped: skipped.length };
  }

  async function convertBytes(name, type, bytes, options, depth = 0) {
    checkCancelled();
    const format = detectFormat({ name, type }, bytes);
    if (!format) throw new ConversionError('unsupported', 'Foldr can’t convert this kind of file.');
    if (format === 'pdf') return convertPdf(bytes, options);
    if (format === 'image') return convertImage(name, bytes, options);
    if (format === 'audio') return convertAudio(name, bytes);
    if (format === 'zip') return convertZip(name, bytes, options, depth);
    const buffer = ownBuffer(bytes);
    return worker.request('convert', { format, name, bytes: buffer }, {
      transfer: [buffer],
      onProgress: ({ done, total }) => options.onProgress?.({ label: `Converting ${FORMATS[format].label} (${done + 1} of ${total})`, done, total }),
    });
  }

  return {
    async convert(file, { ocr = true, onProgress } = {}) {
      cancelled = false;
      const notes = new Set();
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await convertBytes(file.name || 'document', file.type, bytes, { ocr, onProgress, notes });
      return { markdown: result.markdown, title: result.title ?? '', location: Boolean(result.location), notes: [...notes], skipped: result.skipped ?? 0 };
    },

    cancel() {
      cancelled = true;
      worker.cancel();
      recognizer.cancel();
      for (const preview of openDocuments) preview.destroy();
      openDocuments.clear();
    },
  };
}
