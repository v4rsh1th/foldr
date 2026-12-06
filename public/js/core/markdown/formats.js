// Which converter handles a file: decided from its extension and type, and
// checked against the first bytes, since names can be wrong.

import { looksLikeZip } from '../unzip.js';
import { looksLikeText } from './common.js';

export const FORMATS = {
  pdf: { label: 'PDF' },
  docx: { label: 'Word' },
  pptx: { label: 'PowerPoint' },
  xlsx: { label: 'Excel' },
  epub: { label: 'EPUB' },
  html: { label: 'HTML' },
  csv: { label: 'CSV' },
  tsv: { label: 'TSV' },
  json: { label: 'JSON' },
  xml: { label: 'XML' },
  markdown: { label: 'Markdown' },
  text: { label: 'Text' },
  image: { label: 'Image' },
  audio: { label: 'Audio' },
  zip: { label: 'ZIP' },
};

const EXTENSIONS = {
  pdf: 'pdf',
  docx: 'docx', docm: 'docx', dotx: 'docx',
  pptx: 'pptx', pptm: 'pptx', ppsx: 'pptx', potx: 'pptx',
  xlsx: 'xlsx', xlsm: 'xlsx', xltx: 'xlsx',
  epub: 'epub',
  html: 'html', htm: 'html', xhtml: 'html',
  csv: 'csv', tsv: 'tsv', tab: 'tsv',
  json: 'json', jsonl: 'json', ndjson: 'json', geojson: 'json',
  xml: 'xml', rss: 'xml', atom: 'xml', svg: 'xml', opml: 'xml', plist: 'xml',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  txt: 'text', text: 'text', log: 'text', rst: 'text', ini: 'text', cfg: 'text', conf: 'text', yaml: 'text', yml: 'text', toml: 'text', srt: 'text', vtt: 'text',
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', heic: 'image', heif: 'image', avif: 'image', bmp: 'image', tif: 'image', tiff: 'image',
  mp3: 'audio', m4a: 'audio', m4b: 'audio', aac: 'audio', wav: 'audio', flac: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', weba: 'audio',
  mp4: 'audio', m4v: 'audio', mov: 'audio', webm: 'audio', mkv: 'audio',
  zip: 'zip',
};

// Code and config files are shown in a fenced block with this language.
export const CODE_LANGUAGES = { yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', cfg: 'ini', conf: '' };

/** What the file picker offers. */
export const DOCUMENT_ACCEPT = [
  ...Object.keys(EXTENSIONS).map((extension) => `.${extension}`),
  'application/pdf', 'image/*', 'audio/*', 'text/*', 'application/zip', 'application/json', 'application/epub+zip',
].join(',');

export const extensionOf = (name = '') => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';

const startsWithText = (bytes, text) => text.split('').every((char, index) => bytes[index] === char.charCodeAt(0));

/** Format from the name and MIME type alone (for the file list, before reading). */
export function formatFromName({ name = '', type = '' }) {
  const byExtension = EXTENSIONS[extensionOf(name)];
  if (byExtension) return byExtension;
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/') || type.startsWith('video/')) return 'audio';
  if (type === 'text/html') return 'html';
  if (type === 'text/csv') return 'csv';
  if (type.includes('json')) return 'json';
  if (type.includes('xml')) return 'xml';
  if (type === 'application/zip') return 'zip';
  if (type.startsWith('text/')) return 'text';
  return null;
}

/** True when To Markdown can try this file. */
export const isConvertible = (file) => formatFromName(file) !== null;

/**
 * The format to convert a file with, after looking at its bytes. Returns
 * null for files no converter can read.
 */
export function detectFormat({ name = '', type = '' }, bytes) {
  const guess = formatFromName({ name, type });
  if (startsWithText(bytes, '%PDF-')) return 'pdf';
  // Some PDFs have a few bytes of junk before the header, which readers allow.
  if (guess === 'pdf') return new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-') ? 'pdf' : null;
  if (looksLikeZip(bytes)) {
    if (['docx', 'pptx', 'xlsx', 'epub'].includes(guess)) return guess;
    // An EPUB stores its type, uncompressed, as the first file.
    if (new TextDecoder('latin1').decode(bytes.subarray(30, 70)).includes('application/epub+zip')) return 'epub';
    return 'zip';
  }
  if (guess === 'image' || guess === 'audio') return guess;
  if (['docx', 'pptx', 'xlsx', 'epub', 'zip'].includes(guess)) return null;
  if (!looksLikeText(bytes)) return null;
  if (guess) return guess;
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 512)).trimStart().toLowerCase();
  if (start.startsWith('<!doctype html') || start.startsWith('<html')) return 'html';
  if (start.startsWith('<?xml') || start.startsWith('<rss') || start.startsWith('<feed')) return 'xml';
  if (start.startsWith('{') || start.startsWith('[')) return 'json';
  return 'text';
}
