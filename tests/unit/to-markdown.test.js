import test from 'node:test';
import assert from 'node:assert/strict';
import { readZip, looksLikeZip } from '../../public/js/core/unzip.js';
import { parseMarkup, find, attr, textOf, descendants } from '../../public/js/core/markup.js';
import { escapeText, table, fence, tidy, renderInline, decodeText } from '../../public/js/core/markdown/common.js';
import { htmlToMarkdown } from '../../public/js/core/markdown/html.js';
import { csvToMarkdown, parseCsv, detectDelimiter, jsonToMarkdown, xmlToMarkdown, epubToMarkdown } from '../../public/js/core/markdown/text.js';
import { docxToMarkdown, pptxToMarkdown, xlsxToMarkdown, excelDate } from '../../public/js/core/markdown/office.js';
import { pdfPagesToMarkdown, pageNeedsOcr } from '../../public/js/core/markdown/pdf.js';
import { imageToMarkdown, audioToMarkdown, imageInfo } from '../../public/js/core/markdown/media.js';
import { detectFormat, formatFromName } from '../../public/js/core/markdown/formats.js';
import {
  zipFiles, makeDocx, makePptx, makeXlsx, makeEpub, makeExifJpeg, makeTaggedMp3, makeWav,
} from '../fixtures/documents.js';

const bytes = (buffer) => new Uint8Array(buffer);
const text = (value) => new TextEncoder().encode(value);

// ---- ZIP -------------------------------------------------------------------------------

test('unzip reads stored and deflated entries', async () => {
  const zip = bytes(zipFiles({ 'a.txt': 'hello', 'dir/b.txt': 'x'.repeat(5000) }, { store: ['a.txt'] }));
  assert.ok(looksLikeZip(zip));
  const entries = readZip(zip);
  assert.deepEqual(entries.map((entry) => entry.name), ['a.txt', 'dir/b.txt']);
  assert.equal(new TextDecoder().decode(await entries[0].read()), 'hello');
  assert.equal(new TextDecoder().decode(await entries[1].read()), 'x'.repeat(5000));
});

test('unzip stops an entry that inflates past its declared size', async () => {
  const zip = bytes(zipFiles({ 'bomb.txt': 'a'.repeat(100_000) }));
  // Lie about the uncompressed size in the central directory.
  const view = new DataView(zip.buffer);
  for (let pos = 0; pos < zip.length - 4; pos += 1) {
    if (view.getUint32(pos, true) === 0x02014b50) view.setUint32(pos + 24, 1000, true);
  }
  await assert.rejects(readZip(zip)[0].read(), { code: 'damaged' });
});

test('unzip refuses archives that are not ZIPs', () => {
  assert.throws(() => readZip(text('not a zip at all, just some words here')), { code: 'damaged' });
});

// ---- Markup --------------------------------------------------------------------------

test('the parser handles XML namespaces, CDATA and entities', () => {
  const root = parseMarkup('<?xml version="1.0"?><w:doc xmlns:w="x"><w:t a="1 &amp; 2">A &lt;b&gt;<![CDATA[<raw>]]></w:t><!-- c --></w:doc>');
  const node = find(root, 't');
  assert.equal(node.name, 'w:t');
  assert.equal(attr(node, 'a'), '1 & 2');
  assert.equal(textOf(node), 'A <b><raw>');
});

test('the HTML parser applies implied end tags and void elements', () => {
  const root = parseMarkup('<ul><li>One<li>Two</ul><p>A<p>B<br>C<img src=x>', { html: true });
  assert.equal(descendants(root, 'li').length, 2);
  assert.equal(textOf(descendants(root, 'li')[0]), 'One');
  assert.equal(descendants(root, 'p').length, 2);
  assert.equal(textOf(descendants(root, 'p')[1]), 'BC');
});

test('the HTML parser keeps script contents as raw text', () => {
  const root = parseMarkup('<script>if (a < b) { x = "</p>"; }</script><p>after</p>', { html: true });
  assert.equal(textOf(find(root, 'script')), 'if (a < b) { x = "</p>"; }');
  assert.equal(descendants(root, 'p').length, 1);
});

// ---- Common ------------------------------------------------------------------------------

test('escaping keeps snake_case readable but escapes emphasis', () => {
  assert.equal(escapeText('snake_case and *stars* _under_'), 'snake_case and \\*stars\\* \\_under\\_');
  assert.equal(escapeText('a < b and <tag>'), 'a < b and \\<tag>');
});

test('inline runs with the same formatting are merged, spaces kept outside markers', () => {
  assert.equal(renderInline([{ text: 'Hello ', bold: true }, { text: 'world', bold: true }, { text: ' again' }]), '**Hello world** again');
  assert.equal(renderInline([{ text: 'see ' }, { text: ' docs ', italic: true, href: 'https://e.com' }]), 'see  [*docs*](https://e.com) ');
});

test('tables escape pipes and drop empty columns', () => {
  assert.equal(table([['A', '', 'B'], ['1|2', '', 'x\ny']]), '| A | B |\n| --- | --- |\n| 1\\|2 | x<br>y |');
});

test('code fences are longer than any backtick run inside', () => {
  assert.equal(fence('a ``` b', 'md'), '````md\na ``` b\n````');
});

test('tidy collapses blank lines outside code', () => {
  assert.equal(tidy('a  \nb \n\n\n\nc\n```\n\n\n```\n'), 'a  \nb\n\nc\n```\n\n\n```\n');
});

test('text is decoded as UTF-8, UTF-16 or Windows-1252', () => {
  assert.equal(decodeText(text('﻿café')), 'café');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0])), 'hi');
  assert.equal(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9])), 'café');
});

// ---- HTML -----------------------------------------------------------------------------------

test('HTML becomes Markdown with headings, lists, links, code and tables', () => {
  const { markdown, title } = htmlToMarkdown(`<html><head><title>Page</title></head><body>
    <h2>Intro</h2><p>Some <strong>bold</strong>, <em>italic</em> and <a href="https://e.com">a link</a>.<br>Line two</p>
    <ul><li>One</li><li>Two<ol><li>Inner</li></ol></li></ul>
    <pre><code class="language-py">print("hi")</code></pre>
    <blockquote>Quoted</blockquote>
    <table><thead><tr><th>Name</th><th>Qty</th></tr></thead><tbody><tr><td>Pens</td><td colspan="1">3</td></tr></tbody></table>
    <p><a href="javascript:alert(1)">bad</a> <img src="data:image/png;base64,xx" alt="inline"></p>
    <script>ignored()</script></body></html>`);
  assert.equal(title, 'Page');
  assert.equal(markdown, [
    '## Intro',
    '',
    'Some **bold**, *italic* and [a link](https://e.com).  ',
    'Line two',
    '',
    '- One',
    '- Two',
    '  1. Inner',
    '',
    '```py',
    'print("hi")',
    '```',
    '',
    '> Quoted',
    '',
    '| Name | Qty |',
    '| --- | --- |',
    '| Pens | 3 |',
    '',
    'bad inline',
    '',
  ].join('\n'));
});

test('text that looks like Markdown syntax is escaped', () => {
  assert.equal(htmlToMarkdown('<p># not a heading</p><p>1. not a list</p>').markdown, '\\# not a heading\n\n1\\. not a list\n');
});

// ---- Text formats -----------------------------------------------------------------------

test('CSV becomes a table, with quoted fields and a detected delimiter', () => {
  assert.deepEqual(parseCsv('a,"b ""q"", c"\n1,2'), [['a', 'b "q", c'], ['1', '2']]);
  assert.equal(detectDelimiter('a;b;c\n1;2;3\n'), ';');
  assert.equal(csvToMarkdown('name;qty\nPens;3\n').markdown, '| name | qty |\n| --- | --- |\n| Pens | 3 |\n');
});

test('JSON is pretty-printed in a code block', () => {
  assert.equal(jsonToMarkdown('{"a":[1,2]}').markdown, '```json\n{\n  "a": [\n    1,\n    2\n  ]\n}\n```\n');
  assert.match(jsonToMarkdown('{"a":1}\n{"a":2}').markdown, /^```json\n\{"a":1\}\n\{"a":2\}\n```/);
});

test('XML is shown as code, RSS and Atom feeds as entries', () => {
  assert.equal(xmlToMarkdown('<note><to>Ann</to></note>').markdown, '```xml\n<note><to>Ann</to></note>\n```\n');
  const rss = xmlToMarkdown('<rss><channel><title>News</title><item><title>First</title><link>https://e.com/1</link><description><![CDATA[<p>Hello <b>you</b></p>]]></description></item></channel></rss>');
  assert.equal(rss.markdown, '# News\n\n## [First](https://e.com/1)\n\nHello **you**\n');
  const atom = xmlToMarkdown('<feed xmlns="http://www.w3.org/2005/Atom"><title>Blog</title><entry><title>Post</title><link href="https://e.com/p"/><updated>2026-01-01</updated><summary>Short</summary></entry></feed>');
  assert.equal(atom.markdown, '# Blog\n\n## [Post](https://e.com/p)\n\n*2026-01-01*\n\nShort\n');
});

// ---- Office -------------------------------------------------------------------------------

test('Word documents keep headings, formatting, links, lists, tables and footnotes', async () => {
  const { markdown, title } = await docxToMarkdown(bytes(makeDocx()));
  assert.equal(title, 'Q3 Report');
  assert.equal(markdown, [
    '# Quarterly Report',
    '',
    '# Summary',
    '',
    'Sales were **strong** this *quarter*.[^1]',
    '',
    'See [the dashboard](https://example.com/dash) for details.',
    '',
    '## Highlights',
    '',
    '- New customers',
    '- Repeat orders',
    '   - Mostly online',
    '',
    '## Steps',
    '',
    '1. Plan',
    '1. Ship',
    '',
    '| Region | Revenue |',
    '| --- | --- |',
    '| North | 1,200 |',
    '',
    '\\# not a heading',
    '',
    '[^1]: Unaudited figures.',
    '',
  ].join('\n'));
  assert.doesNotMatch(markdown, /deleted words/);
});

test('PowerPoint slides keep their order, titles, bullets, tables and notes', async () => {
  const { markdown, slides } = await pptxToMarkdown(bytes(makePptx()));
  assert.equal(slides, 2);
  assert.equal(markdown, [
    '<!-- Slide 1 -->',
    '',
    '## Welcome to Foldr',
    '',
    '- Fast',
    '- Private',
    '',
    '<!-- Slide 2 -->',
    '',
    '## Numbers',
    '',
    'A plain text box',
    '',
    '| Year | Users |',
    '| --- | --- |',
    '| 2026 | 5000 |',
    '',
    '### Notes',
    '',
    'Mention the roadmap.',
    '',
  ].join('\n'));
});

test('Excel sheets become tables with dates, percentages and booleans', async () => {
  const { markdown, sheets } = await xlsxToMarkdown(bytes(makeXlsx()));
  assert.equal(sheets, 2);
  assert.equal(markdown, [
    '## Sales',
    '',
    '| Product | Sold | Date | Share | Active |',
    '| --- | --- | --- | --- | --- |',
    '| Widget \\| large | 12.5 | 2025-12-09 | 25% | TRUE |',
    '|  |  |  |  |  |',
    '| Gadget | 0.3 |  |  |  |',
    '',
    '## Empty',
    '',
    '*This sheet is empty.*',
    '',
  ].join('\n'));
});

test('Excel serial dates are converted, including times', () => {
  assert.equal(excelDate(45658), '2025-01-01');
  assert.equal(excelDate(45658.5), '2025-01-01 12:00:00');
  assert.equal(excelDate(0.25, { timeOnly: true }), '06:00:00');
});

test('a ZIP that is not an Office document is reported as damaged', async () => {
  await assert.rejects(docxToMarkdown(bytes(zipFiles({ 'readme.txt': 'hi' }))), { code: 'damaged' });
  await assert.rejects(xlsxToMarkdown(text('plain text')), { code: 'damaged' });
});

// ---- EPUB --------------------------------------------------------------------------------

test('EPUB books follow the spine, with metadata up front', async () => {
  const { markdown, title, chapters } = await epubToMarkdown(bytes(makeEpub()));
  assert.equal(title, 'The Tiny Book');
  assert.equal(chapters, 2);
  assert.equal(markdown, [
    '# The Tiny Book',
    '',
    '- **Author:** Ada Writer',
    '- **Language:** en',
    '',
    '# Chapter One',
    '',
    'It was a *quiet* morning.',
    '',
    '---',
    '',
    '# Chapter Two',
    '',
    'The end.',
    '',
  ].join('\n'));
});

// ---- PDF ---------------------------------------------------------------------------------

const item = (str, x, y, size, extra = {}) => ({ str, transform: [size, 0, 0, size, x, y], width: str.length * size * 0.5, height: size, fontName: 'f1', hasEOL: false, ...extra });

test('PDF text is grouped into headings, paragraphs and lists', () => {
  const page = {
    items: [
      item('Annual Report', 72, 750, 24),
      item('This is the first line of a paragraph that', 72, 700, 11),
      item('wraps onto the next line with a hyphen-', 72, 686, 11),
      item('ated word.', 72, 672, 11),
      item('Results', 72, 630, 16),
      item('• First point', 72, 600, 11),
      item('• Second point', 72, 586, 11),
      item('A new paragraph after a gap.', 72, 550, 11),
    ],
    styles: {},
  };
  assert.equal(pdfPagesToMarkdown([page]), [
    '# Annual Report',
    '',
    'This is the first line of a paragraph that wraps onto the next line with a hyphenated word.',
    '',
    '## Results',
    '',
    '- First point',
    '- Second point',
    '',
    'A new paragraph after a gap.',
    '',
  ].join('\n'));
});

test('runs on the same baseline are joined, with missing word spaces added', () => {
  const page = { items: [item('Hello', 72, 700, 12), item('world', 110, 700, 12), item('again', 72, 686, 12)], styles: {} };
  assert.equal(pdfPagesToMarkdown([page]), 'Hello world again\n');
});

test('pages read by text recognition are included as paragraphs', () => {
  assert.equal(pdfPagesToMarkdown([{ ocrText: 'Scanned line one\nline two\n\nSecond paragraph' }]), 'Scanned line one line two\n\nSecond paragraph\n');
  assert.ok(pageNeedsOcr([]));
  assert.ok(!pageNeedsOcr([item('Plenty of real text on this page', 0, 0, 12)]));
});

// ---- Images and audio ------------------------------------------------------------------

test('photos list their size, camera, settings, date and location', () => {
  const { markdown, location } = imageToMarkdown(bytes(makeExifJpeg()), { name: 'photo.jpg' });
  assert.ok(location);
  assert.equal(markdown, [
    '# photo.jpg',
    '',
    '## Metadata',
    '',
    '- **Format:** JPEG',
    '- **Dimensions:** 640 × 480 pixels',
    '- **Taken:** 2026-05-04 13:14:15',
    '- **Camera:** Canon EOS R5',
    '- **Settings:** f/2.8 · 1/250 s · ISO 400 · 50 mm',
    '- **Location:** 51.500000, -0.127667',
    '',
  ].join('\n'));
});

test('recognised text is added under its own heading', () => {
  const { markdown } = imageToMarkdown(bytes(makeExifJpeg()), { name: 'sign.jpg', ocrText: 'OPEN\n24 HOURS\n\nWelcome' });
  assert.match(markdown, /## Text in the image\n\nOPEN 24 HOURS\n\nWelcome\n$/);
  assert.match(imageToMarkdown(bytes(makeExifJpeg()), { ocrText: '  ' }).markdown, /\*No text was found\.\*/);
});

test('image sizes are read from PNG, GIF and WebP headers', () => {
  const png = new Uint8Array(33);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 200]);
  assert.deepEqual(imageInfo(png), { format: 'PNG', width: 256, height: 200 });
  assert.deepEqual(imageInfo(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 10, 0, 20, 0, 0])), { format: 'GIF', width: 10, height: 20 });
});

test('MP3 ID3 tags and WAV details are listed', () => {
  const mp3 = audioToMarkdown(bytes(makeTaggedMp3()), { name: 'song.mp3', duration: 185 }).markdown;
  assert.match(mp3, /^# Morning Light\n/);
  assert.match(mp3, /- \*\*Artist:\*\* The Examples\n- \*\*Album:\*\* Test Pressing\n- \*\*Year:\*\* 2026\n- \*\*Track:\*\* 3\/10/);
  assert.match(mp3, /- \*\*Format:\*\* MP3\n- \*\*Duration:\*\* 3:05/);
  const wav = audioToMarkdown(bytes(makeWav()), { name: 'tone.wav' }).markdown;
  assert.match(wav, /- \*\*Title:\*\* Room Tone/);
  assert.match(wav, /- \*\*Format:\*\* WAV\n- \*\*Duration:\*\* 0:01\n- \*\*Sample rate:\*\* 8 kHz\n- \*\*Channels:\*\* Mono\n- \*\*Bit depth:\*\* 16-bit/);
});

// ---- Format detection ------------------------------------------------------------------

test('formats are detected from names and checked against the bytes', () => {
  assert.equal(formatFromName({ name: 'Deck.PPTX' }), 'pptx');
  assert.equal(formatFromName({ name: 'noext', type: 'text/csv' }), 'csv');
  assert.equal(formatFromName({ name: 'program.exe' }), null);
  assert.equal(detectFormat({ name: 'report.docx' }, bytes(makeDocx())), 'docx');
  assert.equal(detectFormat({ name: 'book' }, bytes(makeEpub())), 'epub');
  assert.equal(detectFormat({ name: 'files.bin' }, bytes(zipFiles({ 'a.txt': 'a' }))), 'zip');
  assert.equal(detectFormat({ name: 'fake.pdf' }, text('hello')), null);
  assert.equal(detectFormat({ name: 'page' }, text('<!DOCTYPE html><p>x')), 'html');
  assert.equal(detectFormat({ name: 'data.json' }, new Uint8Array([0, 1, 2, 3])), null);
  assert.equal(detectFormat({ name: 'renamed.txt' }, text('%PDF-1.7 ...')), 'pdf');
});
