// Word (DOCX), PowerPoint (PPTX) and Excel (XLSX) → Markdown. All three are
// ZIP archives of XML parts (Office Open XML); each part is parsed with
// markup.js and walked for the content that matters in Markdown: headings,
// paragraphs with bold/italic/links, lists, tables, slide titles and notes,
// and sheet cells.

import { readZip, zipIndex } from '../unzip.js';
import {
  parseMarkup, child, children, path, descendants, find, attr, textOf, localName, isElement,
} from '../markup.js';
import {
  ConversionError, renderInline, escapeLineStart, table, heading, tidy, blocks, decodeText, usableHref, escapeText,
} from './common.js';

const notOffice = (kind) => new ConversionError('damaged', `This file doesn’t look like a ${kind} document, or it’s damaged.`);

async function openPackage(bytes, kind) {
  let entries;
  try {
    entries = zipIndex(readZip(bytes));
  } catch (error) {
    if (error?.code === 'encrypted' || error?.code === 'zip64') throw error;
    throw notOffice(kind);
  }
  const cache = new Map();
  const xml = async (name) => {
    const key = name.replace(/^\/+/, '');
    if (!cache.has(key)) {
      const entry = entries.get(key);
      cache.set(key, entry ? parseMarkup(decodeText(await entry.read())) : null);
    }
    return cache.get(key);
  };
  return { entries, xml };
}

/** Resolves a relationship target against the folder of the part that refers to it. */
function resolvePart(from, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const piece of target.split('/')) {
    if (piece === '..') parts.pop();
    else if (piece && piece !== '.') parts.push(piece);
  }
  return parts.join('/');
}

/** A part's relationships: id → { target, type, external }. */
async function relationships(pkg, part) {
  const folder = part.split('/').slice(0, -1).join('/');
  const file = part.split('/').pop();
  const root = await pkg.xml(`${folder ? `${folder}/` : ''}_rels/${file}.rels`);
  const map = new Map();
  for (const rel of descendants(root, 'Relationship')) {
    const target = attr(rel, 'Target') ?? '';
    const external = attr(rel, 'TargetMode') === 'External';
    map.set(attr(rel, 'Id'), { target: external ? target : resolvePart(part, decodeURIComponent(target)), type: attr(rel, 'Type') ?? '', external });
  }
  return map;
}

const on = (element) => {
  if (!element) return false;
  const value = attr(element, 'val');
  return value === null || !['0', 'false', 'off', 'none'].includes(value.toLowerCase());
};

// ---- Word -------------------------------------------------------------------------

async function wordStyles(pkg) {
  const root = await pkg.xml('word/styles.xml');
  const styles = new Map();
  for (const style of descendants(root, 'style')) {
    const id = attr(style, 'styleId');
    const name = (attr(child(style, 'name'), 'val') ?? '').toLowerCase();
    const outline = attr(path(style, 'pPr', 'outlineLvl'), 'val');
    const basedOn = attr(child(style, 'basedOn'), 'val');
    styles.set(id, { name, outline: outline === null ? null : Number(outline), basedOn });
  }
  return styles;
}

/** Heading level (1–6) for a paragraph style, or 0. Follows "based on" a few levels. */
function headingLevel(styles, id, depth = 0) {
  const style = styles.get(id);
  const name = style?.name ?? (id ?? '').toLowerCase();
  if (name === 'title') return 1;
  if (name === 'subtitle') return 2;
  const match = /^heading\s*(\d)$/.exec(name) ?? /^heading(\d)$/.exec((id ?? '').toLowerCase());
  if (match) return Math.min(6, Number(match[1]));
  if (style?.outline !== null && style?.outline !== undefined && style.outline < 9) return Math.min(6, style.outline + 1);
  if (style?.basedOn && depth < 4) return headingLevel(styles, style.basedOn, depth + 1);
  return 0;
}

async function wordNumbering(pkg) {
  const root = await pkg.xml('word/numbering.xml');
  const abstracts = new Map();
  for (const abstract of children(find(root, 'numbering'), 'abstractNum')) {
    const levels = new Map();
    for (const level of children(abstract, 'lvl')) levels.set(attr(level, 'ilvl'), attr(child(level, 'numFmt'), 'val') ?? 'bullet');
    abstracts.set(attr(abstract, 'abstractNumId'), levels);
  }
  const numbers = new Map();
  for (const num of children(find(root, 'numbering'), 'num')) {
    numbers.set(attr(num, 'numId'), abstracts.get(attr(child(num, 'abstractNumId'), 'val')) ?? new Map());
  }
  return numbers;
}

function wordRuns(nodes, ctx, format = {}, segments = []) {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    const name = localName(node.name);
    if (name === 'r') {
      const props = child(node, 'rPr');
      const style = { ...format };
      if (props) {
        if (child(props, 'b')) style.bold = on(child(props, 'b'));
        if (child(props, 'i')) style.italic = on(child(props, 'i'));
        if (child(props, 'strike') || child(props, 'dstrike')) style.strike = on(child(props, 'strike') ?? child(props, 'dstrike'));
      }
      for (const item of node.children) {
        if (!isElement(item)) continue;
        const kind = localName(item.name);
        if (kind === 't') segments.push({ ...style, text: textOf(item) });
        else if (kind === 'tab') segments.push({ ...style, text: ' ' });
        else if (kind === 'br' || kind === 'cr') segments.push(attr(item, 'type') === 'page' ? { raw: true, text: '' } : { raw: true, text: '  \n' });
        else if (kind === 'noBreakHyphen') segments.push({ ...style, text: '-' });
        else if (kind === 'sym') segments.push({ ...style, text: String.fromCharCode(Number.parseInt(attr(item, 'char') ?? '20', 16) & 0xffff) });
        else if (kind === 'drawing' || kind === 'pict') {
          const description = (attr(find(item, 'docPr'), 'descr') ?? attr(find(item, 'docPr'), 'title') ?? '').trim();
          if (description) segments.push({ raw: true, text: `![${escapeText(description)}]()` });
        } else if (kind === 'footnoteReference' || kind === 'endnoteReference') {
          const id = attr(item, 'id');
          ctx.noteRefs.push({ kind: kind === 'footnoteReference' ? 'footnote' : 'endnote', id });
          segments.push({ raw: true, text: `[^${kind === 'footnoteReference' ? '' : 'e'}${id}]` });
        }
      }
    } else if (name === 'hyperlink') {
      const id = attr(node, 'r:id');
      const rel = id ? ctx.rels.get(id) : null;
      const href = rel?.external && usableHref(rel.target) ? rel.target : null;
      wordRuns(node.children, ctx, href ? { ...format, href } : format, segments);
    } else if (['ins', 'smartTag', 'fldSimple', 'customXml', 'sdt', 'sdtContent', 'bdo', 'dir'].includes(name)) {
      wordRuns(node.children, ctx, format, segments);
    }
    // Deleted text (w:del), field instructions and properties are skipped.
  }
  return segments;
}

function wordParagraphText(paragraph, ctx) {
  return renderInline(wordRuns(paragraph.children, ctx)).replace(/^\s+|\s+$/g, '');
}

function wordTable(node, ctx) {
  const rows = children(node, 'tr').map((row) => {
    const cells = [];
    for (const cell of children(row, 'tc')) {
      const text = children(cell).map((item) => {
        if (localName(item.name) === 'p') return wordParagraphText(item, ctx).replace(/ {2}\n/g, '<br>');
        if (localName(item.name) === 'tbl') return wordTable(item, ctx).replace(/\n/g, '<br>');
        return '';
      }).filter(Boolean).join('<br>');
      cells.push(text);
      const span = Number(attr(path(cell, 'tcPr', 'gridSpan'), 'val')) || 1;
      for (let extra = 1; extra < Math.min(span, 50); extra += 1) cells.push('');
    }
    return cells;
  });
  return table(rows.filter((row) => row.some(Boolean)));
}

function wordBody(nodes, ctx) {
  const out = [];
  for (const node of nodes) {
    if (!isElement(node)) continue;
    const name = localName(node.name);
    if (name === 'p') {
      const props = child(node, 'pPr');
      const styleId = attr(child(props, 'pStyle'), 'val');
      const text = wordParagraphText(node, ctx);
      if (!text) continue;
      const level = headingLevel(ctx.styles, styleId);
      const numbering = child(props, 'numPr');
      const numId = attr(child(numbering, 'numId'), 'val');
      const styleName = ctx.styles.get(styleId)?.name ?? '';
      if (level) {
        out.push({ text: heading(level, text.replace(/ {2}\n/g, ' ')) });
      } else if ((numbering && numId !== '0') || /^list (bullet|number)/.test(styleName)) {
        const depth = Math.min(8, Number(attr(child(numbering, 'ilvl'), 'val') ?? 0));
        const formatName = ctx.numbering.get(numId)?.get(String(depth)) ?? (styleName.includes('number') ? 'decimal' : 'bullet');
        const marker = ['bullet', 'none'].includes(formatName) ? '-' : '1.';
        out.push({ text: `${'   '.repeat(depth)}${marker} ${text.replace(/ {2}\n/g, ' ')}`, list: true });
      } else {
        const quote = /quote/.test(styleName);
        const body = text.split('\n').map((line, index) => (index === 0 ? escapeLineStart(line) : line)).join('\n');
        out.push({ text: quote ? body.split('\n').map((line) => `> ${line}`).join('\n') : body });
      }
    } else if (name === 'tbl') {
      out.push({ text: wordTable(node, ctx) });
    } else if (name === 'sdt') {
      out.push({ text: wordBody(child(node, 'sdtContent')?.children ?? [], ctx) });
    }
  }
  // List items stay together (a tight list); everything else is separated by a blank line.
  return out.reduce((text, block, index) => {
    if (!block.text) return text;
    if (!text) return block.text;
    const previous = out.slice(0, index).reverse().find((item) => item.text);
    return text + (block.list && previous?.list ? '\n' : '\n\n') + block.text;
  }, '');
}

async function wordNotes(pkg, ctx, kind) {
  const ids = ctx.noteRefs.filter((ref) => ref.kind === kind).map((ref) => ref.id);
  if (!ids.length) return '';
  const root = await pkg.xml(`word/${kind}s.xml`);
  const notes = [];
  for (const note of descendants(root, kind)) {
    const id = attr(note, 'id');
    if (!ids.includes(id)) continue;
    const text = children(note, 'p').map((p) => wordParagraphText(p, ctx)).filter(Boolean).join(' ');
    if (text) notes.push(`[^${kind === 'footnote' ? '' : 'e'}${id}]: ${text}`);
  }
  return notes.join('\n');
}

async function coreProperties(pkg) {
  const root = await pkg.xml('docProps/core.xml');
  const value = (name) => textOf(find(root, name)).trim();
  return { title: value('title'), author: value('creator'), subject: value('subject') };
}

export async function docxToMarkdown(bytes) {
  const pkg = await openPackage(bytes, 'Word');
  const document = await pkg.xml('word/document.xml');
  const body = path(document, 'document', 'body');
  if (!body) throw notOffice('Word');
  const ctx = {
    styles: await wordStyles(pkg),
    numbering: await wordNumbering(pkg),
    rels: await relationships(pkg, 'word/document.xml'),
    noteRefs: [],
  };
  const main = wordBody(body.children, ctx);
  const notes = blocks(await wordNotes(pkg, ctx, 'footnote'), await wordNotes(pkg, ctx, 'endnote'));
  const { title } = await coreProperties(pkg);
  return { markdown: tidy(blocks(main, notes)), title };
}

// ---- PowerPoint -------------------------------------------------------------------

function shapePosition(shape) {
  const offset = find(shape, 'off');
  return { x: Number(attr(offset, 'x') ?? 0), y: Number(attr(offset, 'y') ?? 0) };
}

function placeholderType(shape) {
  const ph = find(child(shape, 'nvSpPr') ?? child(shape, 'nvGraphicFramePr') ?? child(shape, 'nvPicPr'), 'ph');
  if (!ph) return null;
  return attr(ph, 'type') ?? 'body';
}

function drawingParagraphs(body, bulletsByDefault) {
  const lines = [];
  for (const paragraph of children(body, 'p')) {
    const segments = [];
    for (const item of children(paragraph)) {
      const kind = localName(item.name);
      if (kind === 'r' || kind === 'fld') {
        const props = child(item, 'rPr');
        const linkRel = attr(child(props, 'hlinkClick'), 'r:id');
        segments.push({
          text: textOf(child(item, 't')),
          bold: attr(props, 'b') === '1',
          italic: attr(props, 'i') === '1',
          strike: (attr(props, 'strike') ?? 'noStrike') !== 'noStrike',
          linkRel,
        });
      } else if (kind === 'br') {
        segments.push({ raw: true, text: '  \n' });
      }
    }
    if (!segments.some((segment) => segment.text?.trim())) continue;
    const props = child(paragraph, 'pPr');
    const level = Math.min(8, Number(attr(props, 'lvl') ?? 0));
    const explicitBullet = child(props, 'buChar') || child(props, 'buAutoNum');
    const noBullet = child(props, 'buNone');
    const bullet = !noBullet && (explicitBullet || bulletsByDefault);
    lines.push({ segments, level, bullet, numbered: Boolean(child(props, 'buAutoNum')) });
  }
  return lines;
}

function renderDrawingLines(lines, rels) {
  return lines.map(({ segments, level, bullet, numbered }) => {
    const text = renderInline(segments.map((segment) => {
      const rel = segment.linkRel ? rels.get(segment.linkRel) : null;
      return rel?.external && usableHref(rel.target) ? { ...segment, href: rel.target } : segment;
    })).trim();
    if (!bullet) return escapeLineStart(text);
    return `${'   '.repeat(level)}${numbered ? '1.' : '-'} ${text}`;
  }).reduce((out, line, index, all) => {
    if (!out) return line;
    const tight = /^\s*(-|1\.) /.test(line) && /^\s*(-|1\.) /.test(all[index - 1]);
    return out + (tight ? '\n' : '\n\n') + line;
  }, '');
}

function drawingTable(node) {
  const rows = children(node, 'tr').map((row) => children(row, 'tc').map((cell) => (
    children(child(cell, 'txBody'), 'p').map((p) => descendants(p, 't').map(textOf).join('')).filter(Boolean).join('<br>')
  )));
  return table(rows.filter((row) => row.some(Boolean)));
}

function slideShapes(tree, rels, out) {
  const shapes = children(tree).filter((node) => ['sp', 'grpSp', 'graphicFrame', 'pic'].includes(localName(node.name)));
  // Reading order: top to bottom, then left to right, roughly as on the slide.
  shapes.sort((a, b) => {
    const pa = shapePosition(a);
    const pb = shapePosition(b);
    return Math.abs(pa.y - pb.y) > 200_000 ? pa.y - pb.y : pa.x - pb.x;
  });
  for (const shape of shapes) {
    const kind = localName(shape.name);
    if (kind === 'grpSp') {
      slideShapes(shape, rels, out);
    } else if (kind === 'sp') {
      const type = placeholderType(shape);
      const body = child(shape, 'txBody');
      if (!body) continue;
      const lines = drawingParagraphs(body, ['body', 'obj'].includes(type));
      if (!lines.length) continue;
      if (type === 'title' || type === 'ctrTitle') {
        if (!out.title) {
          out.title = lines.map((line) => renderInline(line.segments).trim()).join(' ').replace(/\s*\n\s*/g, ' ');
          continue;
        }
      }
      if (['sldNum', 'dt', 'ftr'].includes(type)) continue;
      out.blocks.push(renderDrawingLines(lines, rels));
    } else if (kind === 'graphicFrame') {
      const tbl = find(shape, 'tbl');
      if (tbl) out.blocks.push(drawingTable(tbl));
      else if (find(shape, 'chart')) out.blocks.push('*[Chart]*');
    } else if (kind === 'pic') {
      const props = find(shape, 'cNvPr');
      const description = (attr(props, 'descr') ?? '').trim();
      if (description) out.blocks.push(`![${escapeText(description)}]()`);
    }
  }
}

async function slideNotes(pkg, slideRels) {
  const rel = [...slideRels.values()].find((item) => item.type.endsWith('/notesSlide'));
  if (!rel) return '';
  const notes = await pkg.xml(rel.target);
  const tree = find(notes, 'spTree');
  const texts = [];
  for (const shape of children(tree, 'sp')) {
    if (placeholderType(shape) !== 'body') continue;
    const lines = drawingParagraphs(child(shape, 'txBody'), false);
    if (lines.length) texts.push(renderDrawingLines(lines, new Map()));
  }
  return texts.join('\n\n');
}

export async function pptxToMarkdown(bytes) {
  const pkg = await openPackage(bytes, 'PowerPoint');
  const presentation = await pkg.xml('ppt/presentation.xml');
  if (!presentation) throw notOffice('PowerPoint');
  const rels = await relationships(pkg, 'ppt/presentation.xml');
  const slideIds = descendants(find(presentation, 'sldIdLst'), 'sldId');
  const sections = [];
  let number = 0;
  for (const slideId of slideIds) {
    const rel = rels.get(attr(slideId, 'r:id'));
    if (!rel) continue;
    const slide = await pkg.xml(rel.target);
    if (!slide) continue;
    if (attr(find(slide, 'sld'), 'show') === '0') continue;
    number += 1;
    const slideRels = await relationships(pkg, rel.target);
    const out = { title: '', blocks: [] };
    slideShapes(find(slide, 'spTree'), slideRels, out);
    const notes = await slideNotes(pkg, slideRels);
    sections.push(blocks(
      `<!-- Slide ${number} -->`,
      heading(2, out.title ? `${out.title}` : `Slide ${number}`),
      out.blocks,
      notes && `### Notes\n\n${notes}`,
    ));
  }
  const { title } = await coreProperties(pkg);
  return { markdown: tidy(blocks(sections)), title, slides: number };
}

// ---- Excel ------------------------------------------------------------------------

const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormat(code) {
  const cleaned = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  return /[dmyhs]/i.test(cleaned) && !/^[#0.,%\s]*$/.test(cleaned);
}

async function excelStyles(pkg) {
  const root = await pkg.xml('xl/styles.xml');
  const custom = new Map();
  for (const format of descendants(find(root, 'numFmts'), 'numFmt')) {
    custom.set(Number(attr(format, 'numFmtId')), attr(format, 'formatCode') ?? '');
  }
  const xfs = children(find(root, 'cellXfs'), 'xf').map((xf) => {
    const id = Number(attr(xf, 'numFmtId') ?? 0);
    const code = custom.get(id);
    const date = code !== undefined ? isDateFormat(code) : BUILT_IN_DATE_FORMATS.has(id);
    const percent = code !== undefined ? /%/.test(code.replace(/"[^"]*"/g, '')) : id === 9 || id === 10;
    const time = date && (code !== undefined ? !/[dy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) : [18, 19, 20, 21, 45, 46, 47].includes(id));
    return { date, percent, time };
  });
  return xfs;
}

/** Excel's serial date (days since 1899-12-30, with the 1900 leap-year bug) as ISO text. */
export function excelDate(serial, { date1904 = false, timeOnly = false } = {}) {
  const days = serial + (date1904 ? 1462 : 0);
  const ms = Math.round((days - 25569) * 86_400_000);
  const value = new Date(ms);
  if (Number.isNaN(value.getTime())) return String(serial);
  const iso = value.toISOString();
  const time = iso.slice(11, 19);
  if (timeOnly) return time;
  return Number.isInteger(serial) || time === '00:00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

function columnIndex(ref) {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? 'A';
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function formatNumber(raw, style, date1904) {
  const number = Number(raw);
  if (!Number.isFinite(number)) return raw;
  if (style?.date) return excelDate(number, { date1904, timeOnly: style.time });
  if (style?.percent) return `${Number((number * 100).toPrecision(12))}%`;
  // Floating-point noise (0.30000000000000004) is rounded away.
  return String(Number(number.toPrecision(15)));
}

export async function xlsxToMarkdown(bytes) {
  const pkg = await openPackage(bytes, 'Excel');
  const workbook = await pkg.xml('xl/workbook.xml');
  if (!workbook) throw notOffice('Excel');
  const date1904 = ['1', 'true'].includes(attr(find(workbook, 'workbookPr'), 'date1904') ?? '');
  const rels = await relationships(pkg, 'xl/workbook.xml');
  const sharedRoot = await pkg.xml('xl/sharedStrings.xml');
  // A shared string is plain (<t>) or rich text (<r><t>); phonetic guides (<rPh>) are skipped.
  const shared = children(find(sharedRoot, 'sst'), 'si').map((si) => children(si)
    .map((item) => (localName(item.name) === 't' ? textOf(item) : localName(item.name) === 'r' ? textOf(child(item, 't')) : ''))
    .join(''));
  const styles = await excelStyles(pkg);
  const sections = [];
  const sheets = descendants(find(workbook, 'sheets'), 'sheet');
  for (const sheet of sheets) {
    const name = attr(sheet, 'name') ?? 'Sheet';
    const rel = rels.get(attr(sheet, 'r:id'));
    if (!rel || !rel.type.endsWith('/worksheet')) continue;
    const root = await pkg.xml(rel.target);
    const rows = [];
    for (const row of descendants(find(root, 'sheetData'), 'row')) {
      const values = [];
      let next = 0;
      for (const cell of children(row, 'c')) {
        const ref = attr(cell, 'r');
        const column = ref ? columnIndex(ref) : next;
        next = column + 1;
        const type = attr(cell, 't') ?? 'n';
        const raw = textOf(child(cell, 'v'));
        let value = '';
        if (type === 's') value = shared[Number(raw)] ?? '';
        else if (type === 'inlineStr') value = descendants(child(cell, 'is'), 't').map(textOf).join('');
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'str' || type === 'e') value = raw;
        else if (type === 'd') value = raw.replace('T', ' ').replace(/\.000Z?$|Z$/, '');
        else if (raw !== '') value = formatNumber(raw, styles[Number(attr(cell, 's') ?? 0)], date1904);
        values[column] = value;
      }
      const rowIndex = Number(attr(row, 'r')) - 1;
      rows[Number.isFinite(rowIndex) && rowIndex >= 0 ? rowIndex : rows.length] = values;
    }
    const filled = [...rows].map((row) => Array.from(row ?? [], (value) => value ?? ''));
    while (filled.length && !filled[filled.length - 1].some(Boolean)) filled.pop();
    while (filled.length && !filled[0].some(Boolean)) filled.shift();
    const body = filled.length ? table(filled.map((row) => row.map((value) => escapeText(value)))) : '*This sheet is empty.*';
    sections.push(blocks(heading(2, escapeText(name)), body));
  }
  const { title } = await coreProperties(pkg);
  return { markdown: tidy(blocks(sections)), title, sheets: sections.length };
}
