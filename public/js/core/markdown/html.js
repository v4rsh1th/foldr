// HTML → Markdown. Works on the tree from markup.js, so it runs in workers
// and in Node. Also used for EPUB chapters and the HTML inside RSS feeds.

import { parseMarkup, children, find, textOf, isElement } from '../markup.js';
import {
  renderInline, collapseSpace, escapeLineStart, fence, table, heading, indent, tidy, usableHref, link, escapeText,
} from './common.js';

const SKIP = new Set([
  'head', 'script', 'style', 'noscript', 'template', 'svg', 'math', 'iframe', 'object', 'embed', 'canvas',
  'video', 'audio', 'select', 'datalist', 'textarea', 'map', 'meta', 'link', 'base', 'title', 'dialog',
]);
const CONTAINERS = new Set([
  'html', 'body', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'figure', 'figcaption',
  'address', 'details', 'summary', 'center', 'form', 'fieldset', 'legend', 'hgroup', 'search', 'caption', 'dd', 'dt', 'p',
]);
const BLOCKS = new Set([...CONTAINERS, 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'pre', 'blockquote', 'ul', 'ol', 'menu', 'li', 'table', 'dl']);

const BREAK = '\u0000BR\u0000';

function isBlock(node) {
  return isElement(node) && (BLOCKS.has(node.name) || SKIP.has(node.name));
}

function imageMarkdown(node) {
  const alt = collapseSpace(node.attrs.alt ?? node.attrs.title ?? '').trim();
  const src = (node.attrs.src ?? '').trim();
  if (!usableHref(src)) return alt ? escapeText(alt) : '';
  return `![${escapeText(alt)}](${/[\s()]/.test(src) ? `<${src}>` : src})`;
}

function collectInline(node, format, segments, ctx) {
  if (typeof node === 'string') {
    segments.push({ ...format, text: ctx.pre ? node : collapseSpace(node) });
    return;
  }
  if (SKIP.has(node.name)) return;
  const next = { ...format };
  switch (node.name) {
    case 'br':
      segments.push({ raw: true, text: BREAK });
      return;
    case 'img':
      segments.push({ raw: true, text: imageMarkdown(node) });
      return;
    case 'input':
      if (node.attrs.type === 'checkbox') segments.push({ raw: true, text: 'checked' in node.attrs ? '[x] ' : '[ ] ' });
      return;
    case 'button':
      break;
    case 'strong': case 'b':
      next.bold = true;
      break;
    case 'em': case 'i': case 'cite': case 'dfn': case 'var':
      next.italic = true;
      break;
    case 'del': case 's': case 'strike':
      next.strike = true;
      break;
    case 'code': case 'kbd': case 'samp': case 'tt':
      segments.push({ ...format, code: true, text: collapseSpace(textOf(node)) });
      return;
    case 'a':
      if (usableHref(node.attrs.href)) next.href = node.attrs.href.trim();
      break;
    case 'q':
      segments.push({ ...format, text: '“' });
      node.children.forEach((item) => collectInline(item, next, segments, ctx));
      segments.push({ ...format, text: '”' });
      return;
    default:
      break;
  }
  if (next.code) {
    segments.push({ ...next, text: collapseSpace(textOf(node)) });
    return;
  }
  for (const item of node.children) {
    // A block inside inline content (a <div> in a <span>) still breaks the line.
    if (isElement(item) && BLOCKS.has(item.name) && !ctx.inTable) {
      segments.push({ raw: true, text: BREAK });
      collectInline(item, next, segments, ctx);
      segments.push({ raw: true, text: BREAK });
    } else {
      collectInline(item, next, segments, ctx);
    }
  }
}

function inlineText(nodes, ctx) {
  const segments = [];
  nodes.forEach((node) => collectInline(node, {}, segments, ctx));
  const text = renderInline(segments)
    .replace(/ {2,}/g, ' ')
    .split(BREAK)
    .map((line) => line.trim())
    .join(BREAK)
    .replace(new RegExp(`^(${BREAK})+|(${BREAK})+$`, 'g'), '');
  if (ctx.inTable) return text.replaceAll(BREAK, '<br>');
  return text
    .split(BREAK)
    .map((line, index) => (index === 0 || line ? escapeLineStart(line) : line))
    .join('  \n')
    .replace(/^(\s*)/, '');
}

function renderList(node, ctx) {
  const ordered = node.name === 'ol';
  let number = Number.parseInt(node.attrs.start, 10);
  if (!Number.isFinite(number)) number = 1;
  const items = [];
  for (const item of node.children) {
    if (!isElement(item)) {
      if (item.trim()) items.push(`- ${escapeText(collapseSpace(item).trim())}`);
      continue;
    }
    const content = item.name === 'li' ? renderBlocks(item.children, { ...ctx, list: true }) : renderBlock(item, ctx);
    if (!content.trim()) continue;
    const marker = ordered ? `${number}. ` : '- ';
    number += 1;
    const pad = ' '.repeat(marker.length);
    items.push(content.split('\n').map((line, index) => (index === 0 ? marker + line : line ? pad + line : '')).join('\n'));
  }
  return items.join('\n');
}

function tableRows(node) {
  const rows = [];
  for (const item of children(node)) {
    if (item.name === 'tr') rows.push(item);
    else if (['thead', 'tbody', 'tfoot'].includes(item.name)) rows.push(...children(item, 'tr'));
  }
  return rows;
}

function renderTable(node, ctx) {
  const rows = tableRows(node);
  const cellCtx = { ...ctx, inTable: true };
  const data = rows.map((row) => {
    const cells = [];
    for (const cellNode of children(row)) {
      if (cellNode.name !== 'td' && cellNode.name !== 'th') continue;
      const hasBlocks = cellNode.children.some((item) => isElement(item) && BLOCKS.has(item.name) && !['p', 'div', 'span'].includes(item.name));
      const text = hasBlocks
        ? renderBlocks(cellNode.children, { ...ctx, inTable: false }).replace(/\n+/g, '<br>')
        : inlineText(cellNode.children, cellCtx);
      cells.push(text);
      const span = Math.min(50, Number.parseInt(cellNode.attrs.colspan, 10) || 1);
      for (let extra = 1; extra < span; extra += 1) cells.push('');
    }
    return cells;
  }).filter((cells) => cells.some((value) => value.trim()));
  const caption = find(node, 'caption');
  const parts = [];
  if (caption) parts.push(inlineText(caption.children, ctx));
  if (data.length === 1 && data[0].length === 1) parts.push(data[0][0]);
  else if (data.length) parts.push(table(data));
  return parts.filter(Boolean).join('\n\n');
}

function codeLanguage(node) {
  const code = node.children.find((item) => isElement(item) && item.name === 'code');
  const classes = `${node.attrs.class ?? ''} ${code?.attrs.class ?? ''}`;
  return /(?:^|\s)(?:language|lang)-([\w+#-]+)/.exec(classes)?.[1] ?? '';
}

function renderBlock(node, ctx) {
  if (SKIP.has(node.name)) return '';
  switch (node.name) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const text = inlineText(node.children, ctx).replace(/\s*\n\s*/g, ' ').replace(/\s{2,}$/, '');
      return text ? heading(Number(node.name[1]), text) : '';
    }
    case 'hr':
      return '---';
    case 'pre':
      return fence(textOf(node).replace(/^\n/, ''), codeLanguage(node));
    case 'blockquote': {
      const inner = renderBlocks(node.children, ctx);
      return inner ? indent(inner, '> ') : '';
    }
    case 'ul': case 'ol': case 'menu':
      return renderList(node, ctx);
    case 'li':
      return renderList({ name: 'ul', attrs: {}, children: [node] }, ctx);
    case 'table':
      return renderTable(node, ctx);
    case 'dl':
      return children(node).map((item) => {
        const text = renderBlocks(item.children, ctx);
        if (!text) return '';
        return item.name === 'dt' ? `**${text.replace(/\n+/g, ' ')}**` : text;
      }).filter(Boolean).join('\n\n');
    default:
      return renderBlocks(node.children, ctx);
  }
}

/** Renders a list of nodes: runs of inline content become paragraphs, block elements their own blocks. */
function renderBlocks(nodes, ctx) {
  const out = [];
  let inline = [];
  const flush = () => {
    if (!inline.length) return;
    const text = inlineText(inline, ctx);
    if (text.trim()) out.push(text);
    inline = [];
  };
  for (const node of nodes) {
    if (isBlock(node)) {
      flush();
      const text = renderBlock(node, ctx);
      if (text.trim()) out.push(text);
    } else {
      inline.push(node);
    }
  }
  flush();
  return out.join(ctx.list ? '\n' : '\n\n');
}

/** Markdown for a parsed HTML node (or a list of nodes). */
export function nodesToMarkdown(nodes) {
  return renderBlocks(Array.isArray(nodes) ? nodes : [nodes], {});
}

/** The page's title: <title>, else the first <h1>. */
export function htmlTitle(root) {
  const title = collapseSpace(textOf(find(root, 'title'))).trim();
  return title || collapseSpace(textOf(find(root, 'h1'))).trim();
}

/** Converts an HTML document or fragment. Returns { markdown, title }. */
export function htmlToMarkdown(source) {
  const root = parseMarkup(source, { html: true });
  const body = find(root, 'body') ?? root;
  return { markdown: tidy(nodesToMarkdown(body.children)), title: htmlTitle(root) };
}

export { link };
