// Minimal ZIP reader for To Markdown: Office documents (DOCX, PPTX, XLSX)
// and EPUBs are ZIP archives, and plain ZIPs are converted file by file.
// Entries are listed from the central directory (whose sizes are reliable
// even when the local headers use data descriptors) and inflated on demand
// with the platform's DecompressionStream, so nothing is bundled and the
// main thread isn't blocked while decompressing.

export class ZipReadError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipReadError';
    this.code = code;
  }
}

const damaged = () => new ZipReadError('damaged', 'This archive seems to be damaged, so it couldn’t be opened.');

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_COMMENT = 0xffff;

const utf8 = new TextDecoder('utf-8');

/** True when the bytes start like a ZIP archive (including an empty one). */
export function looksLikeZip(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
    && ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6));
}

function findEnd(view) {
  const last = view.byteLength - 22;
  const first = Math.max(0, last - MAX_COMMENT);
  for (let pos = last; pos >= first; pos -= 1) {
    if (view.getUint32(pos, true) === END_SIGNATURE) return pos;
  }
  return -1;
}

async function inflateRaw(data, expected, limit) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const out = new Uint8Array(expected);
  let length = 0;
  for (;;) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch {
      throw damaged();
    }
    if (chunk.done) break;
    // Never trust the declared size: an archive that inflates to more than it
    // says (a "zip bomb") is stopped as soon as it goes over.
    if (length + chunk.value.length > expected || length + chunk.value.length > limit) {
      reader.cancel().catch(() => {});
      throw damaged();
    }
    out.set(chunk.value, length);
    length += chunk.value.length;
  }
  if (length !== expected) throw damaged();
  return out;
}

/**
 * Lists a ZIP's entries. Each entry is { name, size, directory, read() },
 * where read() resolves to the entry's bytes. `maxEntries` and
 * `maxTotalBytes` refuse archives too large to handle in a browser tab.
 */
export function readZip(bytes, { maxEntries = 10_000, maxTotalBytes = 1024 * 1024 * 1024 } = {}) {
  if (bytes.length < 22) throw damaged();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEnd(view);
  if (end < 0) throw damaged();
  const count = view.getUint16(end + 10, true);
  const centralSize = view.getUint32(end + 12, true);
  const centralOffset = view.getUint32(end + 16, true);
  if (count === 0xffff || centralOffset === 0xffffffff) {
    throw new ZipReadError('zip64', 'This archive is in the ZIP64 format, which Foldr can’t open yet.');
  }
  if (centralOffset + centralSize > end) throw damaged();
  if (count > maxEntries) throw new ZipReadError('too-many', `This archive holds ${count.toLocaleString('en')} files, more than Foldr can open at once.`);

  const entries = [];
  let total = 0;
  let pos = centralOffset;
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== CENTRAL_SIGNATURE) throw damaged();
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const size = view.getUint32(pos + 24, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = utf8.decode(bytes.subarray(pos + 46, pos + 46 + nameLength)).replace(/\\/g, '/');
    pos += 46 + nameLength + extraLength + commentLength;
    const directory = name.endsWith('/');
    total += size;
    if (total > maxTotalBytes) throw new ZipReadError('too-large', 'This archive unpacks to more data than Foldr can handle in a browser tab.');

    entries.push({
      name,
      size,
      directory,
      encrypted: Boolean(flags & 1),
      async read() {
        if (flags & 1) throw new ZipReadError('encrypted', `“${name}” is password-protected, so it couldn’t be read.`);
        if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) throw damaged();
        const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
        if (start + compressedSize > bytes.length) throw damaged();
        const data = bytes.subarray(start, start + compressedSize);
        if (method === 0) {
          if (compressedSize !== size) throw damaged();
          return data;
        }
        if (method === 8) return inflateRaw(data, size, maxTotalBytes);
        throw new ZipReadError('method', `“${name}” is compressed in a way Foldr can’t read.`);
      },
    });
  }
  return entries;
}

/** A name → entry map of the files (not folders) in a ZIP, for documents that are ZIPs inside. */
export function zipIndex(entries) {
  const map = new Map();
  for (const entry of entries) if (!entry.directory) map.set(entry.name.replace(/^\/+/, ''), entry);
  return map;
}
