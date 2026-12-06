// Text-based formats → Markdown: CSV/TSV become a table, JSON and XML a
// code block (RSS and Atom feeds a list of entries), and plain text or
// Markdown is passed through. Also EPUB, whose chapters are XHTML.

import { readZip, zipIndex } from '../unzip.js';
import { parseMarkup, child, children, find, descendants, attr, textOf, localName } from '../markup.js';
import { nodesToMarkdown, htmlToMarkdown } from './html.js';
import {
  ConversionError, table, fence, heading, tidy, blocks, decodeText, escapeText, definitionList, link, usableHref, collapseSpace,
} from './common.js';

// ---- CSV ------------------------------------------------------------------------------

/** Picks the delimiter that splits the first lines most consistently. */
export function detectDelimiter(text) {
  const sample = text.slice(0, 16_384).split(/\r\n?|\n/).filter(Boolean).slice(0, 20);
  let best = ',';
  let bestScore = 0;
  for (const delimiter of [',', ';', '\t', '|']) {
    const counts = sample.map((line) => parseCsv(line, delimiter)[0]?.length ?? 0);
    const first = counts[0] ?? 0;
    if (first < 2) continue;
    const consistent = counts.filter((count) => count === first).length;
    const score = consistent * first;
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

/** RFC 4180 CSV: quoted fields may hold delimiters, quotes ("") and line breaks. */
export function parseCsv(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function csvToMarkdown(text, { delimiter } = {}) {
  const rows = parseCsv(text, delimiter ?? detectDelimiter(text)).filter((row) => row.some((value) => value.trim()));
  if (!rows.length) return { markdown: '' };
  return { markdown: tidy(table(rows.map((row) => row.map((value) => escapeText(value.trim()))))), rows: rows.length };
}

// ---- JSON -----------------------------------------------------------------------------

export function jsonToMarkdown(text) {
  try {
    return { markdown: tidy(fence(JSON.stringify(JSON.parse(text), null, 2), 'json')) };
  } catch {
    // JSON Lines, or JSON with comments: shown as written.
    return { markdown: tidy(fence(text.trim(), 'json')) };
  }
}

// ---- XML, RSS and Atom ------------------------------------------------------------------

const feedText = (node) => collapseSpace(textOf(node)).trim();

/** HTML found in a feed's description, as Markdown. */
const feedHtml = (node) => {
  const raw = textOf(node).trim();
  return raw ? htmlToMarkdown(raw).markdown.trim() : '';
};

function rssToMarkdown(channel) {
  const items = children(channel, 'item').map((item) => {
    const title = feedText(child(item, 'title')) || 'Untitled';
    const href = feedText(child(item, 'link'));
    const date = feedText(child(item, 'pubDate')) || feedText(child(item, 'date'));
    const body = feedHtml(child(item, 'encoded')) || feedHtml(child(item, 'description'));
    return blocks(heading(2, usableHref(href) ? link(escapeText(title), href) : escapeText(title)), date && `*${escapeText(date)}*`, body);
  });
  return blocks(
    heading(1, escapeText(feedText(child(channel, 'title')) || 'Feed')),
    feedHtml(child(channel, 'description')),
    items,
  );
}

function atomToMarkdown(feed) {
  const entries = children(feed, 'entry').map((entry) => {
    const title = feedText(child(entry, 'title')) || 'Untitled';
    const linkNode = children(entry, 'link').find((item) => (attr(item, 'rel') ?? 'alternate') === 'alternate');
    const href = attr(linkNode, 'href') ?? '';
    const date = feedText(child(entry, 'updated')) || feedText(child(entry, 'published'));
    const content = child(entry, 'content') ?? child(entry, 'summary');
    const isHtml = ['html', 'xhtml'].includes(attr(content, 'type') ?? '');
    const body = content ? (isHtml ? feedHtml(content) : escapeText(feedText(content))) : '';
    return blocks(heading(2, usableHref(href) ? link(escapeText(title), href) : escapeText(title)), date && `*${escapeText(date)}*`, body);
  });
  return blocks(heading(1, escapeText(feedText(child(feed, 'title')) || 'Feed')), feedText(child(feed, 'subtitle')) && escapeText(feedText(child(feed, 'subtitle'))), entries);
}

export function xmlToMarkdown(text) {
  const root = parseMarkup(text);
  const top = children(root)[0];
  if (top && localName(top.name) === 'rss') {
    const channel = child(top, 'channel');
    if (channel) return { markdown: tidy(rssToMarkdown(channel)), title: feedText(child(channel, 'title')) };
  }
  if (top && localName(top.name) === 'feed') return { markdown: tidy(atomToMarkdown(top)), title: feedText(child(top, 'title')) };
  if (top && localName(top.name) === 'html') return htmlToMarkdown(text);
  return { markdown: tidy(fence(text.trim(), 'xml')) };
}

// ---- Plain text -------------------------------------------------------------------------

export function plainTextToMarkdown(text, { language = '' } = {}) {
  if (language) return { markdown: tidy(fence(text, language)) };
  return { markdown: tidy(text) };
}

// ---- EPUB ------------------------------------------------------------------------------

function resolveHref(base, href) {
  const parts = base.split('/').slice(0, -1);
  for (const piece of href.split('#')[0].split('/')) {
    if (piece === '..') parts.pop();
    else if (piece && piece !== '.') parts.push(piece);
  }
  return parts.map((piece) => {
    try {
      return decodeURIComponent(piece);
    } catch {
      return piece;
    }
  }).join('/');
}

export async function epubToMarkdown(bytes, { onProgress = () => {} } = {}) {
  let entries;
  try {
    entries = zipIndex(readZip(bytes));
  } catch (error) {
    if (error?.code === 'encrypted') throw error;
    throw new ConversionError('damaged', 'This file doesn’t look like an EPUB book, or it’s damaged.');
  }
  const read = async (name) => {
    const entry = entries.get(name);
    return entry ? decodeText(await entry.read()) : null;
  };
  const container = await read('META-INF/container.xml');
  const opfPath = attr(find(container ? parseMarkup(container) : null, 'rootfile'), 'full-path');
  const opfText = opfPath ? await read(opfPath) : null;
  if (!opfText) throw new ConversionError('damaged', 'This file doesn’t look like an EPUB book, or it’s damaged.');
  if (entries.has('META-INF/encryption.xml')) {
    const encryption = parseMarkup(await read('META-INF/encryption.xml'));
    // Font obfuscation is harmless; anything else is DRM.
    const algorithms = descendants(encryption, 'EncryptionMethod').map((method) => attr(method, 'Algorithm') ?? '');
    if (algorithms.some((algorithm) => !/obfuscation|fonts\/idpf|font-obfuscation|adobe.com\/2006\/obfuscation/i.test(algorithm))) {
      throw new ConversionError('drm', 'This book is protected with DRM, so its text can’t be read.');
    }
  }
  const opf = parseMarkup(opfText);
  const metadata = find(opf, 'metadata');
  const meta = (name) => descendants(metadata, name).map((node) => collapseSpace(textOf(node)).trim()).filter(Boolean);
  const title = meta('title')[0] ?? '';
  const manifest = new Map();
  for (const item of descendants(find(opf, 'manifest'), 'item')) {
    manifest.set(attr(item, 'id'), { href: resolveHref(opfPath, attr(item, 'href') ?? ''), type: attr(item, 'media-type') ?? '' });
  }
  const spine = descendants(find(opf, 'spine'), 'itemref')
    .filter((ref) => attr(ref, 'linear') !== 'no')
    .map((ref) => manifest.get(attr(ref, 'idref')))
    .filter((item) => item && /html|xml/.test(item.type));

  const chapters = [];
  for (const [index, item] of spine.entries()) {
    onProgress({ done: index, total: spine.length });
    const source = await read(item.href);
    if (!source) continue;
    const root = parseMarkup(source, { html: true });
    const body = find(root, 'body') ?? root;
    const markdown = nodesToMarkdown(body.children).trim();
    if (markdown) chapters.push(markdown);
  }
  const description = meta('description')[0];
  const front = blocks(
    title && heading(1, escapeText(title)),
    definitionList([
      ['Author', meta('creator').join(', ')],
      ['Publisher', meta('publisher')[0]],
      ['Published', meta('date')[0]],
      ['Language', meta('language')[0]],
      ['Identifier', meta('identifier')[0]],
    ]),
    description && (description.includes('<') ? htmlToMarkdown(description).markdown : escapeText(description)),
  );
  return { markdown: tidy(blocks(front, chapters.join('\n\n---\n\n'))), title, chapters: chapters.length };
}
