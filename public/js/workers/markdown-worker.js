// To Markdown worker: converts Office documents, EPUBs, HTML and text
// formats off the main thread, so a large spreadsheet or book doesn't freeze
// the page. It speaks the same message protocol as the PDF worker, so
// PdfWorkerClient drives it. PDFs, images, audio and ZIPs are coordinated on
// the main thread (markdown-converter.js), which sends their documents here.

import { docxToMarkdown, pptxToMarkdown, xlsxToMarkdown } from '../core/markdown/office.js';
import {
  csvToMarkdown, jsonToMarkdown, xmlToMarkdown, plainTextToMarkdown, epubToMarkdown,
} from '../core/markdown/text.js';
import { htmlToMarkdown } from '../core/markdown/html.js';
import { decodeText } from '../core/markdown/common.js';
import { CODE_LANGUAGES, extensionOf } from '../core/markdown/formats.js';

const converters = {
  docx: (bytes) => docxToMarkdown(bytes),
  pptx: (bytes) => pptxToMarkdown(bytes),
  xlsx: (bytes) => xlsxToMarkdown(bytes),
  epub: (bytes, { progress }) => epubToMarkdown(bytes, { onProgress: progress }),
  html: (bytes) => htmlToMarkdown(decodeText(bytes)),
  csv: (bytes) => csvToMarkdown(decodeText(bytes)),
  tsv: (bytes) => csvToMarkdown(decodeText(bytes), { delimiter: '\t' }),
  json: (bytes) => jsonToMarkdown(decodeText(bytes)),
  xml: (bytes) => xmlToMarkdown(decodeText(bytes)),
  markdown: (bytes) => plainTextToMarkdown(decodeText(bytes)),
  text: (bytes, { name }) => plainTextToMarkdown(decodeText(bytes), { language: CODE_LANGUAGES[extensionOf(name)] }),
};

const handlers = {
  async convert({ format, name, bytes }, { progress }) {
    const convert = converters[format];
    if (!convert) throw Object.assign(new Error('unsupported'), { code: 'unsupported', message: 'Foldr can’t convert this kind of file.' });
    const { markdown, title = '' } = await convert(new Uint8Array(bytes), { name, progress });
    return { markdown, title };
  },
};

function serializeError(error) {
  if (error?.code && error.message && error.code !== 'internal') return { code: error.code, message: error.message };
  if (error instanceof RangeError || /allocation failed|out of memory|invalid array length|invalid string length/i.test(error?.message ?? '')) {
    return { code: 'memory', message: 'Your browser ran out of memory converting this file. Close other tabs, or try a smaller file.' };
  }
  return { code: 'internal', message: 'This file couldn’t be converted. It may be damaged or in a format Foldr doesn’t understand.' };
}

self.addEventListener('message', async (event) => {
  const { id, type, payload } = event.data;
  const handler = handlers[type];
  try {
    if (!handler) throw new Error(`Unknown request ${type}`);
    const progress = (info) => self.postMessage({ id, type: 'progress', progress: info });
    self.postMessage({ id, type: 'result', result: await handler(payload, { progress }) });
  } catch (error) {
    const expected = error?.code && error.code !== 'internal';
    (expected ? console.info : console.error)(`Foldr markdown worker: ${type} failed:`, error?.name, error?.code ?? '', error?.message);
    self.postMessage({ id, type: 'error', error: serializeError(error) });
  }
});
