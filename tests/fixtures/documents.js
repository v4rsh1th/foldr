// Small documents for the To Markdown tests, built in code so their content
// is easy to read and assert on: Word, PowerPoint and Excel files, an EPUB,
// a ZIP of mixed files, a photo with EXIF and GPS, and tagged audio. Office
// files and EPUBs are ZIPs of XML; they're written with real Deflate
// compression, as Office does.

import { deflateRawSync, crc32 } from 'node:zlib';

/** A ZIP archive (Buffer) from { name: string | Buffer }. `store` lists names to keep uncompressed. */
export function zipFiles(files, { store = [] } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const stored = store.includes(name) || data.length === 0;
    const packed = stored ? data : deflateRawSync(data);
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, packed);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(stored ? 0 : 8, 10);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(packed.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const run = (text, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (content, style, numbering) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${numbering ?? ''}</w:pPr>${content}</w:p>`;
const listItem = (text, numId, level = 0) => para(run(text), 'ListParagraph', `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`);

/** A Word document with a title, headings, formatting, a link, lists, a table and a footnote. */
export function makeDocx() {
  const body = [
    para(run('Quarterly Report'), 'Title'),
    para(run('Summary'), 'Heading1'),
    para(run('Sales were ') + run('strong', '<w:b/>') + run(' this ') + run('quarter', '<w:i/>') + run('.') + '<w:r><w:footnoteReference w:id="1"/></w:r>'),
    para(`${run('See ')}<w:hyperlink r:id="rIdLink">${run('the dashboard')}</w:hyperlink>${run(' for details.')}`),
    para(run('Highlights'), 'Heading2'),
    listItem('New customers', 1),
    listItem('Repeat orders', 1),
    listItem('Mostly online', 1, 1),
    para(run('Steps'), 'Heading2'),
    listItem('Plan', 2),
    listItem('Ship', 2),
    '<w:tbl><w:tr><w:tc>' + para(run('Region')) + '</w:tc><w:tc>' + para(run('Revenue')) + '</w:tc></w:tr>'
      + '<w:tr><w:tc>' + para(run('North')) + '</w:tc><w:tc>' + para(run('1,200')) + '</w:tc></w:tr></w:tbl>',
    para(run('# not a heading')),
    '<w:p><w:pPr/><w:del><w:r><w:delText>deleted words</w:delText></w:r></w:del></w:p>',
  ].join('');
  return zipFiles({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    'word/styles.xml': `<?xml version="1.0"?><w:styles ${W}>
      <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
      <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
      <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
      <w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/></w:style></w:styles>`,
    'word/numbering.xml': `<?xml version="1.0"?><w:numbering ${W}>
      <w:abstractNum w:abstractNumId="10"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="20"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="20"/></w:num></w:numbering>`,
    'word/footnotes.xml': `<?xml version="1.0"?><w:footnotes ${W}><w:footnote w:id="1">${para(run('Unaudited figures.'))}</w:footnote></w:footnotes>`,
    'word/_rels/document.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdLink" Type="${REL}/hyperlink" Target="https://example.com/dash" TargetMode="External"/></Relationships>`,
    'docProps/core.xml': '<?xml version="1.0"?><cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Q3 Report</dc:title></cp:coreProperties>',
  });
}

const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const shape = (type, paragraphs, y) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr>${type ? `<p:ph type="${type}"/>` : ''}</p:nvPr></p:nvSpPr>
  <p:spPr><a:xfrm><a:off x="100" y="${y}"/><a:ext cx="10" cy="10"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/>${paragraphs.map((text) => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;

/** A two-slide deck: titles, bullet points, a text box, a table and speaker notes. */
export function makePptx() {
  const slide1 = `<?xml version="1.0"?><p:sld ${A}><p:cSld><p:spTree>${shape('body', ['Fast', 'Private'], 2000000)}${shape('title', ['Welcome to Foldr'], 100)}</p:spTree></p:cSld></p:sld>`;
  const slide2 = `<?xml version="1.0"?><p:sld ${A}><p:cSld><p:spTree>${shape('title', ['Numbers'], 100)}${shape(null, ['A plain text box'], 1000000)}
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="3000000"/></p:xfrm>
    <a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Year</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Users</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
    <a:tr><a:tc><a:txBody><a:p><a:r><a:t>2026</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>5000</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>
    </p:spTree></p:cSld></p:sld>`;
  const notes = `<?xml version="1.0"?><p:notes ${A}><p:cSld><p:spTree>${shape('body', ['Mention the roadmap.'], 0)}</p:spTree></p:cSld></p:notes>`;
  return zipFiles({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'ppt/presentation.xml': `<?xml version="1.0"?><p:presentation ${A}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId3" Type="${REL}/slide" Target="slides/slide2.xml"/><Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`,
    'ppt/slides/slide1.xml': slide1,
    'ppt/slides/slide2.xml': slide2,
    'ppt/slides/_rels/slide2.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
    'ppt/notesSlides/notesSlide1.xml': notes,
  });
}

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** A workbook with two sheets: shared and inline strings, numbers, a date, a percentage and a boolean. */
export function makeXlsx() {
  return zipFiles({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': `<?xml version="1.0"?><workbook ${S}><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="/xl/worksheets/sheet2.xml"/>
      <Relationship Id="rId3" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `<?xml version="1.0"?><sst ${S}><si><t>Product</t></si><si><t>Sold</t></si><si><r><t>Date</t></r></si><si><t>Widget | large</t></si><si><t>Share</t></si></sst>`,
    'xl/styles.xml': `<?xml version="1.0"?><styleSheet ${S}><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="9"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet ${S}><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>4</v></c><c r="E1" t="inlineStr"><is><t>Active</t></is></c></row>
      <row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>12.5</v></c><c r="C2" s="1"><v>46000</v></c><c r="D2" s="2"><v>0.25</v></c><c r="E2" t="b"><v>1</v></c></row>
      <row r="4"><c r="A4" t="str"><v>Gadget</v></c><c r="B4"><v>0.30000000000000004</v></c></row>
      </sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `<?xml version="1.0"?><worksheet ${S}><sheetData/></worksheet>`,
  });
}

/** A two-chapter EPUB 3 book with metadata. */
export function makeEpub() {
  return zipFiles({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/content.opf': `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>The Tiny Book</dc:title><dc:creator>Ada Writer</dc:creator><dc:language>en</dc:language></metadata>
      <manifest><item id="c2" href="text/chapter%202.xhtml" media-type="application/xhtml+xml"/><item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/><item id="css" href="style.css" media-type="text/css"/></manifest>
      <spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    'OEBPS/text/one.xhtml': '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter One</h1><p>It was a <em>quiet</em> morning.</p></body></html>',
    'OEBPS/text/chapter 2.xhtml': '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter Two</h1><p>The end.</p></body></html>',
    'OEBPS/style.css': 'p { margin: 0 }',
  }, { store: ['mimetype'] });
}

// ---- Media ---------------------------------------------------------------------------

function ifdEntries(entries, dataStart) {
  // entries: [tag, type, count, valueBytes(Buffer)] → big-endian IFD + data area.
  const head = Buffer.alloc(2 + entries.length * 12 + 4);
  head.writeUInt16BE(entries.length, 0);
  const data = [];
  let dataOffset = dataStart + head.length;
  entries.forEach(([tag, type, count, value], index) => {
    const at = 2 + index * 12;
    head.writeUInt16BE(tag, at);
    head.writeUInt16BE(type, at + 2);
    head.writeUInt32BE(count, at + 4);
    if (value.length <= 4) value.copy(head, at + 8);
    else {
      head.writeUInt32BE(dataOffset, at + 8);
      data.push(value);
      dataOffset += value.length;
    }
  });
  return Buffer.concat([head, ...data]);
}

const asciiValue = (text) => Buffer.from(`${text}\0`, 'latin1');
const rational = (...pairs) => {
  const out = Buffer.alloc(pairs.length * 8);
  pairs.forEach(([n, d], index) => { out.writeUInt32BE(n, index * 8); out.writeUInt32BE(d, index * 8 + 4); });
  return out;
};
const short = (value) => { const out = Buffer.alloc(4); out.writeUInt16BE(value, 0); return out; };
const long = (value) => { const out = Buffer.alloc(4); out.writeUInt32BE(value, 0); return out; };

/** A minimal JPEG header with EXIF (camera, settings, date, GPS) and a 640×480 frame header. */
export function makeExifJpeg() {
  // Layout: TIFF header (8) | IFD0 | Exif IFD | GPS IFD, offsets computed in order.
  const ifd0Entries = (exifAt, gpsAt) => [
    [0x010f, 2, 6, asciiValue('Canon')],
    [0x0110, 2, 13, asciiValue('Canon EOS R5')],
    [0x8769, 4, 1, long(exifAt)],
    [0x8825, 4, 1, long(gpsAt)],
  ];
  const probe = ifdEntries(ifd0Entries(0, 0), 8);
  const exifEntries = [
    [0x829a, 5, 1, rational([1, 250])],
    [0x829d, 5, 1, rational([28, 10])],
    [0x8827, 3, 1, short(400)],
    [0x9003, 2, 20, asciiValue('2026:05:04 13:14:15')],
    [0x920a, 5, 1, rational([50, 1])],
  ];
  const exifAt = 8 + probe.length;
  const exif = ifdEntries(exifEntries, exifAt);
  const gpsAt = exifAt + exif.length;
  const gps = ifdEntries([
    [1, 2, 2, Buffer.from('N\0')],
    [2, 5, 3, rational([51, 1], [30, 1], [0, 1])],
    [3, 2, 2, Buffer.from('W\0')],
    [4, 5, 3, rational([0, 1], [7, 1], [3960, 100])],
  ], gpsAt);
  const tiff = Buffer.concat([Buffer.from('MM\0\x2a\0\0\0\x08', 'latin1'), ifdEntries(ifd0Entries(exifAt, gpsAt), 8), exif, gps]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.alloc(2), Buffer.from('Exif\0\0', 'latin1'), tiff]);
  app1.writeUInt16BE(app1.length - 2, 2);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.from([0xff, 0xd9])]);
}

function id3Frame(id, text) {
  const body = Buffer.concat([Buffer.from([3]), Buffer.from(text, 'utf8')]);
  const header = Buffer.alloc(10);
  header.write(id, 0, 'latin1');
  const size = body.length;
  header[4] = (size >> 21) & 0x7f; header[5] = (size >> 14) & 0x7f; header[6] = (size >> 7) & 0x7f; header[7] = size & 0x7f;
  return Buffer.concat([header, body]);
}

/** An ID3v2.4 tag (title, artist, album, year, track) followed by one silent MPEG frame header. */
export function makeTaggedMp3() {
  const frames = Buffer.concat([
    id3Frame('TIT2', 'Morning Light'), id3Frame('TPE1', 'The Examples'), id3Frame('TALB', 'Test Pressing'),
    id3Frame('TDRC', '2026'), id3Frame('TRCK', '3/10'),
  ]);
  const header = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
  const size = frames.length;
  header[6] = (size >> 21) & 0x7f; header[7] = (size >> 14) & 0x7f; header[8] = (size >> 7) & 0x7f; header[9] = size & 0x7f;
  return Buffer.concat([header, frames, Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(413)]);
}

/** One second of 8 kHz mono 16-bit silence, with a RIFF INFO title. */
export function makeWav() {
  const title = Buffer.from('Room Tone\0', 'latin1');
  const info = Buffer.concat([Buffer.from('INFO'), Buffer.from('INAM'), Buffer.alloc(4), title]);
  info.writeUInt32LE(title.length, 8);
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.alloc(4), info]);
  list.writeUInt32LE(info.length, 4);
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(8000, 12); fmt.writeUInt32LE(16000, 16); fmt.writeUInt16LE(2, 20); fmt.writeUInt16LE(16, 22);
  const data = Buffer.concat([Buffer.from('data'), Buffer.alloc(4), Buffer.alloc(16000)]);
  data.writeUInt32LE(16000, 4);
  const body = Buffer.concat([Buffer.from('WAVE'), fmt, list, data]);
  const riff = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), body]);
  riff.writeUInt32LE(body.length, 4);
  return riff;
}
