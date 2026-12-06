// Building blocks shared by the To Markdown converters: escaping, inline
// formatting, tables, code fences and final tidying. The output is GitHub
// Flavored Markdown, kept plain and readable, since it's often pasted into
// notes or handed to an AI model.

export class ConversionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ConversionError';
    this.code = code;
  }
}

/**
 * Escapes text so Markdown shows it literally. Only what would actually
 * change the meaning is escaped: underscores inside words (snake_case) and a
 * '<' that can't start a tag are left alone, to keep the text readable.
 */
export function escapeText(text) {
  return text
    .replace(/[\\`*[\]]/g, '\\$&')
    .replace(/(^|[^A-Za-z0-9])_|_(?=[^A-Za-z0-9]|$)/g, (match) => match.replace('_', '\\_'))
    .replace(/<(?=[A-Za-z/!?])/g, '\\<');
}

/** Escapes what would start a block (heading, quote, list, rule) at the start of a line. */
export function escapeLineStart(line) {
  return line
    .replace(/^(\s*)([#>+])/, '$1\\$2')
    .replace(/^(\s*)([-=])(?=\s|\2|$)/, '$1\\$2')
    .replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2');
}

/** Collapses runs of whitespace (including newlines) into single spaces, as HTML does. */
export const collapseSpace = (text) => text.replace(/[ \t\n\r\f\v]+/g, ' ');

/**
 * Joins inline segments { text, bold, italic, strike, code, href } into
 * Markdown. Neighbours with the same formatting are merged first, so runs
 * split by an editor don't come out as `**a****b**`, and spaces are moved
 * outside the markers, where Markdown needs them.
 */
export function renderInline(segments) {
  const merged = [];
  for (const segment of segments) {
    if (!segment.text) continue;
    const previous = merged[merged.length - 1];
    if (previous && !previous.raw && !segment.raw && ['bold', 'italic', 'strike', 'code', 'href'].every((key) => (previous[key] ?? false) === (segment[key] ?? false))) {
      previous.text += segment.text;
    } else {
      merged.push({ ...segment });
    }
  }
  let out = '';
  for (const segment of merged) {
    if (segment.raw) {
      out += segment.text;
      continue;
    }
    const lead = /^\s*/.exec(segment.text)[0];
    const trail = segment.text.trim() ? /\s*$/.exec(segment.text)[0] : '';
    let body = segment.text.slice(lead.length, segment.text.length - trail.length);
    if (!body) {
      out += segment.text;
      continue;
    }
    if (segment.code) {
      const ticks = '`'.repeat(Math.max(1, ...[...body.matchAll(/`+/g)].map((match) => match[0].length + 1)));
      body = `${ticks}${/^`|`$/.test(body) ? ` ${body} ` : body}${ticks}`;
    } else {
      body = escapeText(body);
      if (segment.strike) body = `~~${body}~~`;
      if (segment.italic) body = `*${body}*`;
      if (segment.bold) body = `**${body}**`;
    }
    if (segment.href) body = link(body, segment.href);
    out += lead + body + trail;
  }
  return out;
}

/** A Markdown link; angle brackets keep URLs with spaces or parentheses intact. */
export function link(label, href) {
  const url = /[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href;
  return `[${label || href}](${url})`;
}

/** True for links worth keeping: not scripts, and not in-page anchors. */
export function usableHref(href) {
  if (!href) return false;
  const value = href.trim();
  return value !== '' && !value.startsWith('#') && !/^(javascript|vbscript|data):/i.test(value);
}

const cell = (value) => String(value ?? '')
  .replace(/\r\n?|\n/g, '<br>')
  .replace(/\|/g, '\\|')
  .trim();

/**
 * A GFM table. The first row is the header; rows are padded to the widest,
 * and columns that are empty in every row are dropped.
 */
export function table(rows) {
  const cleaned = rows.map((row) => row.map(cell));
  const width = Math.max(0, ...cleaned.map((row) => row.length));
  if (!width) return '';
  const keep = [];
  for (let column = 0; column < width; column += 1) {
    if (cleaned.some((row) => row[column])) keep.push(column);
  }
  if (!keep.length) return '';
  const lines = cleaned.map((row) => `| ${keep.map((column) => row[column] ?? '').join(' | ')} |`);
  lines.splice(1, 0, `| ${keep.map(() => '---').join(' | ')} |`);
  return lines.join('\n');
}

/** A fenced code block, with a fence longer than any backtick run inside. */
export function fence(text, language = '') {
  const longest = Math.max(2, ...[...text.matchAll(/`{3,}/g)].map((match) => match[0].length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}${language}\n${text.replace(/\n+$/, '')}\n${ticks}`;
}

export const heading = (level, text) => `${'#'.repeat(Math.min(6, Math.max(1, level)))} ${text.trim()}`;

/** A bullet list of "**Label:** value" lines, skipping empty values. */
export function definitionList(pairs) {
  return pairs
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
    .map(([label, value]) => `- **${label}:** ${escapeText(String(value).replace(/\s+/g, ' ').trim())}`)
    .join('\n');
}

/** Prefixes every line of a block, e.g. for block quotes ('> ') or list continuation. */
export const indent = (text, prefix) => text.split('\n').map((line) => (line ? prefix + line : prefix.trimEnd())).join('\n');

/**
 * Final clean-up: unify line endings, drop trailing spaces (except the two
 * that make a hard line break), and allow at most one blank line in a row,
 * outside code fences.
 */
export function tidy(markdown) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let fenceMarker = null;
  let blank = 0;
  for (const raw of lines) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fenceMarker) {
      out.push(raw);
      if (marker && marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length && raw.trim() === marker) fenceMarker = null;
      continue;
    }
    if (marker) fenceMarker = marker;
    const line = / {2}$/.test(raw) && raw.trim() ? raw.replace(/\s+$/, '  ') : raw.replace(/\s+$/, '');
    if (!line.trim()) {
      blank += 1;
      if (blank > 1 || !out.length) continue;
      out.push('');
      continue;
    }
    blank = 0;
    out.push(line);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.length ? `${out.join('\n')}\n` : '';
}

/** Joins non-empty blocks with blank lines. */
export const blocks = (...items) => items.flat().filter((item) => item && String(item).trim()).join('\n\n');

// ---- Text decoding -------------------------------------------------------------------

/**
 * Decodes text bytes: UTF-8 (with or without a byte order mark), UTF-16 with
 * a byte order mark, and otherwise Windows-1252, which is what older
 * Windows tools usually wrote.
 */
export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start));
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** True when bytes look like text rather than binary data (no NUL bytes in the first 8 KB, unless UTF-16). */
export function looksLikeText(bytes) {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return true;
  const sample = bytes.subarray(0, 8192);
  let control = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte < 9 || (byte > 13 && byte < 32)) control += 1;
  }
  return control <= sample.length * 0.02;
}
