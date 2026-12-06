// PDF → Markdown from the text PDF.js extracts. A PDF has no paragraphs or
// headings, just positioned runs of text, so the structure is inferred:
// runs are joined into lines by their baseline, lines into paragraphs by the
// gaps between them, and lines set noticeably larger than the body text
// become headings. Bullets and hyphenated line breaks are tidied up.

import { escapeText, escapeLineStart, heading, tidy } from './common.js';

const BULLET = /^\s*([•◦▪▫●○■□‣⁃∙·*-])\s+/;
const NUMBERED = /^\s*(\d{1,3}|[a-z])[.)]\s+/i;

/** Font size of a PDF.js text item, from its transform matrix. */
function itemSize(item) {
  const [a, b, c, d] = item.transform;
  return Math.hypot(c, d) || Math.hypot(a, b) || item.height || 0;
}

/** Groups a page's text items into lines: { text, size, x, y, bold }. */
export function pageLines(items, styles = {}) {
  const lines = [];
  let current = null;
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const size = itemSize(item);
    const x = item.transform[4];
    const y = item.transform[5];
    const fontFamily = styles[item.fontName]?.fontFamily ?? '';
    const bold = /bold|black|heavy|semibold/i.test(`${item.fontName} ${fontFamily}`);
    const sameLine = current && Math.abs(y - current.y) <= Math.max(1.5, Math.min(size, current.size) * 0.4);
    if (!current || (!sameLine && (item.str.trim() || current.text.trim()))) {
      if (current && current.text.trim()) lines.push(current);
      current = { text: '', size: 0, x, y, end: x, chars: 0, boldChars: 0 };
    }
    if (item.str) {
      // A gap wider than a third of the font size is a word space PDF.js didn't report.
      const gap = x - current.end;
      if (current.text && !/\s$/.test(current.text) && !/^\s/.test(item.str) && gap > size * 0.3) current.text += ' ';
      current.text += item.str;
      const chars = item.str.trim().length;
      current.size = Math.max(current.size, chars ? size : 0);
      current.chars += chars;
      if (bold) current.boldChars += chars;
      current.end = x + (item.width ?? 0);
    }
    if (item.hasEOL) {
      if (current.text.trim()) lines.push(current);
      current = null;
    }
  }
  if (current && current.text.trim()) lines.push(current);
  return lines.map((line) => ({ ...line, text: line.text.replace(/\s+/g, ' ').trim(), bold: line.chars > 0 && line.boldChars / line.chars > 0.8 }));
}

/** The size most of the text is set in, weighted by characters. */
export function bodySize(lines) {
  const counts = new Map();
  for (const line of lines) {
    const key = Math.round(line.size * 2) / 2;
    counts.set(key, (counts.get(key) ?? 0) + line.chars);
  }
  let best = 0;
  let bestCount = -1;
  for (const [size, count] of counts) {
    if (count > bestCount) {
      best = size;
      bestCount = count;
    }
  }
  return best;
}

/** Heading levels for the sizes clearly larger than the body: the biggest is level 1. */
function headingLevels(lines, body) {
  const sizes = [...new Set(lines
    .filter((line) => line.size >= body * 1.18 && line.text.length <= 140)
    .map((line) => Math.round(line.size * 2) / 2))]
    .sort((a, b) => b - a)
    .slice(0, 4);
  return new Map(sizes.map((size, index) => [size, index + 1]));
}

function joinLines(previous, next) {
  // Words hyphenated across a line break are joined back together.
  if (/[a-z]-$/.test(previous) && /^[a-z]/.test(next)) return previous.slice(0, -1) + next;
  return `${previous} ${next}`;
}

/**
 * Converts pages, each { items, styles } as from PDF.js getTextContent(),
 * plus an optional `ocrText` for pages read by text recognition.
 */
export function pdfPagesToMarkdown(pages) {
  const pageLineSets = pages.map((page) => (page.ocrText !== undefined ? null : pageLines(page.items ?? [], page.styles)));
  const all = pageLineSets.flat().filter(Boolean);
  const body = bodySize(all) || 12;
  const levels = headingLevels(all, body);
  const out = [];

  pages.forEach((page, pageIndex) => {
    if (page.ocrText !== undefined) {
      const text = page.ocrText.trim();
      if (text) out.push(text.split(/\n{2,}/).map((paragraph) => escapeLineStart(escapeText(paragraph.replace(/\s*\n\s*/g, ' ')))).join('\n\n'));
      return;
    }
    const lines = pageLineSets[pageIndex];
    let paragraph = null;
    const flush = () => {
      if (!paragraph) return;
      out.push(paragraph.kind === 'list' ? paragraph.text : escapeLineStart(paragraph.text));
      paragraph = null;
    };
    let previous = null;
    for (const line of lines) {
      const sizeKey = Math.round(line.size * 2) / 2;
      const level = levels.get(sizeKey);
      const text = escapeText(line.text);
      if (level && line.text.length <= 140) {
        // A heading that wraps onto a second line, at the same size, continues.
        if (paragraph?.kind === 'heading' && paragraph.level === level && previous && previous.y - line.y < line.size * 1.8) {
          paragraph.text += ` ${text}`;
        } else {
          flush();
          paragraph = { kind: 'heading', level, text };
        }
        previous = line;
        continue;
      }
      if (paragraph?.kind === 'heading') {
        out.push(heading(paragraph.level, paragraph.text));
        paragraph = null;
      }
      const bullet = BULLET.exec(line.text);
      const numbered = NUMBERED.exec(line.text);
      const gap = previous ? previous.y - line.y : 0;
      const lineHeight = Math.max(line.size, previous?.size ?? 0) || body;
      const newParagraph = !paragraph || gap > lineHeight * 1.65 || gap < -lineHeight
        || Math.abs(line.size - (previous?.size ?? line.size)) > 1.5;
      if (bullet || (numbered && line.text.length > numbered[0].length)) {
        flush();
        const marker = bullet ? '-' : `${numbered[1]}.`;
        const rest = escapeText(line.text.slice((bullet ?? numbered)[0].length));
        // Lettered items (a., b.) become bullets: Markdown only numbers with digits.
        paragraph = { kind: 'list', text: `${marker === '-' || /^\d/.test(marker) ? marker : '-'} ${rest}` };
      } else if (paragraph && !newParagraph) {
        paragraph.text = joinLines(paragraph.text, text);
      } else {
        flush();
        paragraph = { kind: 'text', text: line.bold && line.text.length < 100 ? `**${text}**` : text };
      }
      previous = line;
    }
    if (paragraph?.kind === 'heading') {
      out.push(heading(paragraph.level, paragraph.text));
      paragraph = null;
    }
    flush();
  });

  // Consecutive list items form one tight list.
  const merged = [];
  for (const block of out) {
    const last = merged[merged.length - 1];
    if (last && /^(- |\d+\. )/.test(block) && /(^|\n)(- |\d+\. )[^\n]*$/.test(last)) merged[merged.length - 1] = `${last}\n${block}`;
    else merged.push(block);
  }
  return tidy(merged.join('\n\n'));
}

/** True when a page has (almost) no extractable text, so it's probably a scanned image. */
export function pageNeedsOcr(items) {
  const chars = items.reduce((sum, item) => sum + (item.str?.trim().length ?? 0), 0);
  return chars < 20;
}
