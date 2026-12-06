// A small, forgiving XML and HTML parser. Workers have no DOMParser, and the
// converters must also run in Node for the unit tests, so To Markdown parses
// Office XML, EPUB pages and HTML with this instead.
//
// The result is a plain tree: elements are { name, attrs, children } and
// text is a string. In HTML mode names are lower-cased, void elements need
// no closing tag, <script>/<style> contents are kept as raw text, and the
// usual implied end tags (<p>, <li>, <td>, <tr>, <option>) are applied.
// Malformed markup never throws: unmatched end tags are ignored and open
// elements are closed at the end.

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', shy: '­',
  copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', minus: '−',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»',
  bull: '•', middot: '·', deg: '°', times: '×', divide: '÷', plusmn: '±', para: '¶', sect: '§',
  euro: '€', pound: '£', yen: '¥', cent: '¢', dagger: '†', Dagger: '‡', prime: '′', Prime: '″',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', frac12: '½', frac14: '¼', frac34: '¾',
  sup1: '¹', sup2: '²', sup3: '³', iexcl: '¡', iquest: '¿', ensp: ' ', emsp: ' ', thinsp: ' ',
  zwj: '‍', zwnj: '‌', lrm: '‎', rlm: '‏', check: '✓', hearts: '♥', star: '☆',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç',
  Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë', Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï',
  Ntilde: 'Ñ', Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø', Ugrave: 'Ù',
  Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý', szlig: 'ß', agrave: 'à', aacute: 'á', acirc: 'â',
  atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê',
  euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ', ograve: 'ò', oacute: 'ó',
  ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü',
  yacute: 'ý', yuml: 'ÿ', OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', alpha: 'α', beta: 'β',
  gamma: 'γ', delta: 'δ', pi: 'π', sigma: 'σ', mu: 'μ', omega: 'ω', infin: '∞', ne: '≠', le: '≤', ge: '≥',
};

/** Decodes character references (&amp; &#169; &#xA9;). Unknown names are left as written. */
export function decodeEntities(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);?/gi, (match, ref) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
      return String.fromCodePoint(code);
    }
    const value = NAMED_ENTITIES[ref];
    return value !== undefined && (match.endsWith(';') || ref in { amp: 1, lt: 1, gt: 1, quot: 1, nbsp: 1 }) ? value : match;
  });
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript', 'template']);
const BLOCK_CLOSES_P = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer',
  'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);
// Opening `key` implicitly closes an open element in `value`, unless an element in `scope` is reached first.
const IMPLIED = {
  li: { close: ['li'], scope: ['ul', 'ol', 'menu'] },
  dt: { close: ['dt', 'dd'], scope: ['dl'] },
  dd: { close: ['dt', 'dd'], scope: ['dl'] },
  tr: { close: ['tr', 'td', 'th'], scope: ['table', 'thead', 'tbody', 'tfoot'] },
  td: { close: ['td', 'th'], scope: ['tr', 'table'] },
  th: { close: ['td', 'th'], scope: ['tr', 'table'] },
  thead: { close: ['tbody', 'tfoot', 'tr', 'td', 'th'], scope: ['table'] },
  tbody: { close: ['thead', 'tbody', 'tfoot', 'tr', 'td', 'th'], scope: ['table'] },
  tfoot: { close: ['thead', 'tbody', 'tr', 'td', 'th'], scope: ['table'] },
  option: { close: ['option'], scope: ['select', 'datalist'] },
};

const ATTRIBUTE = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseAttributes(source, html) {
  const attrs = {};
  ATTRIBUTE.lastIndex = 0;
  let match;
  while ((match = ATTRIBUTE.exec(source))) {
    const name = html ? match[1].toLowerCase() : match[1];
    if (name in attrs) continue;
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

/** Parses `text` as XML, or as HTML with `{ html: true }`. Returns the root node, named '#root'. */
export function parseMarkup(text, { html = false } = {}) {
  const root = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const pushText = (value) => {
    if (!value) return;
    const { children } = top();
    if (typeof children[children.length - 1] === 'string') children[children.length - 1] += value;
    else children.push(value);
  };
  const closeTo = (index) => { stack.length = Math.max(1, index); };
  const findOpen = (names, scope = []) => {
    for (let i = stack.length - 1; i > 0; i -= 1) {
      if (names.includes(stack[i].name)) return i;
      if (scope.includes(stack[i].name)) return -1;
    }
    return -1;
  };

  const length = text.length;
  let pos = 0;
  while (pos < length) {
    const lt = text.indexOf('<', pos);
    if (lt < 0) {
      pushText(decodeEntities(text.slice(pos)));
      break;
    }
    if (lt > pos) pushText(decodeEntities(text.slice(pos, lt)));
    pos = lt;
    const next = text[pos + 1];

    if (text.startsWith('<!--', pos)) {
      const end = text.indexOf('-->', pos + 4);
      pos = end < 0 ? length : end + 3;
    } else if (text.startsWith('<![CDATA[', pos)) {
      const end = text.indexOf(']]>', pos + 9);
      pushText(text.slice(pos + 9, end < 0 ? length : end));
      pos = end < 0 ? length : end + 3;
    } else if (next === '!' || next === '?') {
      const end = text.indexOf('>', pos + 2);
      pos = end < 0 ? length : end + 1;
    } else if (next === '/') {
      const end = text.indexOf('>', pos + 2);
      if (end < 0) { pushText(text.slice(pos)); break; }
      let name = text.slice(pos + 2, end).trim();
      if (html) name = name.toLowerCase();
      pos = end + 1;
      const index = findOpen([name]);
      if (index > 0) closeTo(index);
      else if (html && name === 'p') top().children.push({ name: 'p', attrs: {}, children: [] });
    } else if (/[A-Za-z_:]/.test(next ?? '')) {
      // Find the end of the tag, skipping '>' inside quoted attribute values.
      let end = pos + 1;
      let quote = null;
      for (; end < length; end += 1) {
        const char = text[end];
        if (quote) { if (char === quote) quote = null; } else if (char === '"' || char === '\'') quote = char;
        else if (char === '>') break;
      }
      if (end >= length) { pushText(decodeEntities(text.slice(pos))); break; }
      const source = text.slice(pos + 1, end);
      pos = end + 1;
      const nameEnd = source.search(/[\s/]|$/);
      let name = source.slice(0, nameEnd);
      if (html) name = name.toLowerCase();
      const selfClosing = source.endsWith('/');
      const attrs = parseAttributes(source.slice(nameEnd, selfClosing ? -1 : undefined), html);
      const node = { name, attrs, children: [] };

      if (html) {
        if (BLOCK_CLOSES_P.has(name)) {
          const index = findOpen(['p'], ['button', 'table', 'td', 'th', 'li', 'blockquote', 'div', 'section', 'article']);
          if (index > 0) closeTo(index);
        }
        const implied = IMPLIED[name];
        if (implied) {
          const index = findOpen(implied.close, implied.scope);
          if (index > 0) closeTo(index);
        }
      }
      top().children.push(node);
      if (html && VOID.has(name)) continue;
      if (selfClosing) continue;
      if (html && RAW_TEXT.has(name)) {
        const close = text.toLowerCase().indexOf(`</${name}`, pos);
        const raw = text.slice(pos, close < 0 ? length : close);
        if (raw) node.children.push(name === 'title' || name === 'textarea' ? decodeEntities(raw) : raw);
        const tagEnd = close < 0 ? -1 : text.indexOf('>', close);
        pos = tagEnd < 0 ? length : tagEnd + 1;
        continue;
      }
      stack.push(node);
    } else {
      pushText('<');
      pos += 1;
    }
  }
  return root;
}

// ---- Querying --------------------------------------------------------------------
// Office XML is written with conventional prefixes (w:, a:, p:), but nothing
// requires them, so lookups match on the local name (the part after ':').

export const localName = (name) => {
  const colon = name.indexOf(':');
  return colon < 0 ? name : name.slice(colon + 1);
};

const isElement = (node) => typeof node === 'object' && node !== null;
const matches = (node, name) => isElement(node) && (node.name === name || localName(node.name) === name);

/** The first child element with this (local) name. */
export function child(node, name) {
  return node?.children.find((item) => matches(item, name)) ?? null;
}

/** Every child element with this (local) name, or every child element with no name. */
export function children(node, name) {
  return (node?.children ?? []).filter((item) => (name ? matches(item, name) : isElement(item)));
}

/** A path of child names, e.g. path(root, 'w:document', 'w:body'). */
export function path(node, ...names) {
  let current = node;
  for (const name of names) {
    current = child(current, name);
    if (!current) return null;
  }
  return current;
}

/** Every descendant element with this (local) name, in document order. */
export function descendants(node, name) {
  const found = [];
  const walk = (current) => {
    for (const item of current.children) {
      if (!isElement(item)) continue;
      if (matches(item, name)) found.push(item);
      walk(item);
    }
  };
  if (node) walk(node);
  return found;
}

/** The first descendant element with this (local) name. */
export function find(node, name) {
  if (!node) return null;
  for (const item of node.children) {
    if (!isElement(item)) continue;
    if (matches(item, name)) return item;
    const found = find(item, name);
    if (found) return found;
  }
  return null;
}

/**
 * An attribute by exact name, else by local name: attr(node, 'r:id') also
 * finds 'rel:id' (but not a plain 'id'), and attr(node, 'val') finds 'w:val'.
 */
export function attr(node, name) {
  if (!node) return null;
  if (name in node.attrs) return node.attrs[name];
  const local = localName(name);
  const prefixed = name.includes(':');
  for (const key of Object.keys(node.attrs)) {
    if (localName(key) === local && (!prefixed || key.includes(':'))) return node.attrs[key];
  }
  return null;
}

/** All the text inside a node. */
export function textOf(node) {
  if (typeof node === 'string') return node;
  if (!node) return '';
  let out = '';
  for (const item of node.children) out += typeof item === 'string' ? item : textOf(item);
  return out;
}

export { isElement };
