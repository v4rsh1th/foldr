// Images and audio → Markdown: what the file says about itself. For photos
// that's the picture size and EXIF (camera, settings, date, GPS location,
// captions); for audio the tags (title, artist, album…) and the technical
// details. Everything is read from the bytes, without decoding the picture
// or the sound. Text in images is added separately, by text recognition.

import { definitionList, heading, blocks, tidy, escapeText } from './common.js';

const ascii = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length));
const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');

// ---- Image size --------------------------------------------------------------------

/** { width, height, format } from the image header, or null. */
export function imageInfo(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length > 24 && ascii(bytes, 1, 3) === 'PNG') return { format: 'PNG', width: view.getUint32(16), height: view.getUint32(20) };
  if (bytes.length > 10 && ascii(bytes, 0, 3) === 'GIF') return { format: 'GIF', width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (bytes.length > 30 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    const chunk = ascii(bytes, 12, 4);
    if (chunk === 'VP8X') return { format: 'WebP', width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) };
    if (chunk === 'VP8 ') return { format: 'WebP', width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = view.getUint32(21, true);
      return { format: 'WebP', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    return { format: 'WebP' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    while (pos + 9 < bytes.length) {
      if (bytes[pos] !== 0xff) { pos += 1; continue; }
      const marker = bytes[pos + 1];
      if (marker === 0xff) { pos += 1; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; }
      const length = view.getUint16(pos + 2);
      if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { format: 'JPEG', height: view.getUint16(pos + 5), width: view.getUint16(pos + 7) };
      }
      if (marker === 0xda) break;
      pos += 2 + length;
    }
    return { format: 'JPEG' };
  }
  if (bytes.length > 12 && ascii(bytes, 4, 4) === 'ftyp' && /hei|mif1|avif|heix|msf1/.test(ascii(bytes, 8, 4))) {
    // HEIC/AVIF: the first 'ispe' (image spatial extents) box holds the size.
    const limit = Math.min(bytes.length - 20, 512 * 1024);
    for (let pos = 8; pos < limit; pos += 1) {
      if (bytes[pos] === 0x69 && ascii(bytes, pos, 4) === 'ispe') {
        return { format: ascii(bytes, 8, 4).startsWith('avi') ? 'AVIF' : 'HEIC', width: view.getUint32(pos + 8), height: view.getUint32(pos + 12) };
      }
    }
    return { format: 'HEIC' };
  }
  if (bytes.length > 26 && ascii(bytes, 0, 2) === 'BM') return { format: 'BMP', width: view.getInt32(18, true), height: Math.abs(view.getInt32(22, true)) };
  return null;
}

// ---- EXIF -------------------------------------------------------------------------

const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

const TAGS = {
  0x010e: 'ImageDescription', 0x010f: 'Make', 0x0110: 'Model', 0x0112: 'Orientation', 0x0131: 'Software', 0x0132: 'DateTime',
  0x013b: 'Artist', 0x8298: 'Copyright', 0x8769: 'ExifIFD', 0x8825: 'GPSIFD',
  0x829a: 'ExposureTime', 0x829d: 'FNumber', 0x8822: 'ExposureProgram', 0x8827: 'ISO', 0x9003: 'DateTimeOriginal',
  0x9010: 'OffsetTimeOriginal', 0x9209: 'Flash', 0x920a: 'FocalLength', 0x9286: 'UserComment', 0xa405: 'FocalLength35',
  0xa434: 'LensModel', 0xa433: 'LensMake', 0xa002: 'PixelWidth', 0xa003: 'PixelHeight', 0x9204: 'ExposureBias',
  0x9c9b: 'XPTitle', 0x9c9c: 'XPComment', 0x9c9d: 'XPAuthor', 0x9c9e: 'XPKeywords', 0x9c9f: 'XPSubject',
};
const GPS_TAGS = { 1: 'LatRef', 2: 'Lat', 3: 'LonRef', 4: 'Lon', 5: 'AltRef', 6: 'Alt' };

function readIfd(tiff, view, offset, little, names, out, depth = 0) {
  if (offset + 2 > tiff.length || depth > 3) return;
  const count = view.getUint16(offset, little);
  for (let i = 0; i < count; i += 1) {
    const entry = offset + 2 + i * 12;
    if (entry + 12 > tiff.length) return;
    const tag = view.getUint16(entry, little);
    const name = names[tag];
    if (!name) continue;
    const type = view.getUint16(entry + 2, little);
    const n = view.getUint32(entry + 4, little);
    const size = (TYPE_SIZES[type] ?? 1) * n;
    if (size > 65_536) continue;
    const at = size <= 4 ? entry + 8 : view.getUint32(entry + 8, little);
    if (at + size > tiff.length) continue;
    const values = [];
    if (type === 2) {
      out[name] = utf8.decode(tiff.subarray(at, at + n)).replace(/\0[\s\S]*$/, '').trim();
      continue;
    }
    if (type === 1 || type === 7) {
      out[name] = tiff.subarray(at, at + n);
      continue;
    }
    for (let k = 0; k < Math.min(n, 16); k += 1) {
      const pos = at + k * TYPE_SIZES[type];
      if (type === 3) values.push(view.getUint16(pos, little));
      else if (type === 4) values.push(view.getUint32(pos, little));
      else if (type === 9) values.push(view.getInt32(pos, little));
      else if (type === 5) values.push(view.getUint32(pos, little) / (view.getUint32(pos + 4, little) || 1));
      else if (type === 10) values.push(view.getInt32(pos, little) / (view.getInt32(pos + 4, little) || 1));
    }
    if (name === 'ExifIFD') readIfd(tiff, view, values[0], little, TAGS, out, depth + 1);
    else if (name === 'GPSIFD') {
      const gps = {};
      readIfd(tiff, view, values[0], little, GPS_TAGS, gps, depth + 1);
      out.gps = gps;
    } else {
      out[name] = values.length === 1 ? values[0] : values;
    }
  }
}

/** Reads the tags To Markdown shows from a TIFF-structured EXIF payload. */
export function parseExif(tiff) {
  const out = {};
  if (tiff.length < 8) return out;
  const order = ascii(tiff, 0, 2);
  if (order !== 'II' && order !== 'MM') return out;
  const little = order === 'II';
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  readIfd(tiff, view, view.getUint32(4, little), little, TAGS, out);
  return out;
}

/** The EXIF payload (TIFF structure) of a JPEG, PNG or WebP, or null. */
export function findExif(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    while (pos + 4 < bytes.length && bytes[pos] === 0xff) {
      const marker = bytes[pos + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const length = view.getUint16(pos + 2);
      if (marker === 0xe1 && ascii(bytes, pos + 4, 6) === 'Exif\0\0') return bytes.subarray(pos + 10, pos + 2 + length);
      pos += 2 + length;
    }
    return null;
  }
  if (ascii(bytes, 1, 3) === 'PNG') {
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const length = view.getUint32(pos);
      const type = ascii(bytes, pos + 4, 4);
      if (type === 'eXIf') return bytes.subarray(pos + 8, pos + 8 + length);
      if (type === 'IDAT' || type === 'IEND') break;
      pos += 12 + length;
    }
    return null;
  }
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const type = ascii(bytes, pos, 4);
      const length = view.getUint32(pos + 4, true);
      if (type === 'EXIF') {
        const data = bytes.subarray(pos + 8, pos + 8 + length);
        return ascii(data, 0, 6) === 'Exif\0\0' ? data.subarray(6) : data;
      }
      pos += 8 + length + (length & 1);
    }
  }
  return null;
}

/** PNG text chunks (tEXt, iTXt): keyword → text. */
export function pngText(bytes) {
  const out = {};
  if (ascii(bytes, 1, 3) !== 'PNG') return out;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const length = view.getUint32(pos);
    const type = ascii(bytes, pos + 4, 4);
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    if (type === 'tEXt' || type === 'iTXt') {
      const zero = data.indexOf(0);
      if (zero > 0) {
        const keyword = latin1.decode(data.subarray(0, zero));
        if (type === 'tEXt') out[keyword] = latin1.decode(data.subarray(zero + 1));
        else if (data[zero + 1] === 0) {
          // Uncompressed iTXt: skip the language tag and translated keyword.
          let at = zero + 3;
          at = data.indexOf(0, at) + 1;
          at = data.indexOf(0, at) + 1;
          if (at > 0) out[keyword] = utf8.decode(data.subarray(at));
        }
      }
    }
    if (type === 'IEND') break;
    pos += 12 + length;
  }
  return out;
}

const xpText = (value) => (value instanceof Uint8Array ? new TextDecoder('utf-16le').decode(value).replace(/\0+$/, '').trim() : '');

function userComment(value) {
  if (!(value instanceof Uint8Array) || value.length <= 8) return '';
  const code = ascii(value, 0, 8).replace(/\0/g, '');
  const body = value.subarray(8);
  const text = code === 'UNICODE' ? new TextDecoder('utf-16be').decode(body) : utf8.decode(body);
  return text.replace(/\0+$/, '').trim();
}

function exifDate(value) {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value ?? '');
  return match ? `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}${match[6] ? `:${match[6]}` : ''}` : value;
}

function exposure(seconds) {
  if (!seconds) return '';
  return seconds >= 1 ? `${Number(seconds.toFixed(1))} s` : `1/${Math.round(1 / seconds)} s`;
}

function coordinate(values, ref) {
  if (!Array.isArray(values) || values.length < 3) return null;
  const decimal = values[0] + values[1] / 60 + values[2] / 3600;
  if (!Number.isFinite(decimal)) return null;
  return (ref === 'S' || ref === 'W' ? -decimal : decimal);
}

/** Location from parsed GPS tags as { latitude, longitude, altitude }, or null. */
export function gpsLocation(gps) {
  if (!gps) return null;
  const latitude = coordinate(gps.Lat, gps.LatRef);
  const longitude = coordinate(gps.Lon, gps.LonRef);
  if (latitude === null || longitude === null || (latitude === 0 && longitude === 0)) return null;
  const below = gps.AltRef instanceof Uint8Array ? gps.AltRef[0] === 1 : gps.AltRef === 1;
  const altitude = typeof gps.Alt === 'number' ? (below ? -gps.Alt : gps.Alt) : null;
  return { latitude, longitude, altitude };
}

/**
 * Markdown for an image's metadata. Returns { markdown, location } where
 * `location` says whether GPS coordinates were included.
 */
export function imageToMarkdown(bytes, { name = 'Image', ocrText } = {}) {
  const info = imageInfo(bytes) ?? {};
  const tiff = findExif(bytes);
  const exif = tiff ? parseExif(tiff) : {};
  const text = pngText(bytes);
  const location = gpsLocation(exif.gps);
  const make = (exif.Make ?? '').trim();
  const model = (exif.Model ?? '').trim();
  const cameraName = make && model.toLowerCase().startsWith(make.toLowerCase()) ? model : [make, model].filter(Boolean).join(' ');
  const takenAt = exif.DateTimeOriginal ?? exif.DateTime;
  const taken = takenAt ? `${exifDate(takenAt)}${exif.OffsetTimeOriginal ? ` (UTC${exif.OffsetTimeOriginal})` : ''}` : '';
  const width = info.width ?? exif.PixelWidth;
  const height = info.height ?? exif.PixelHeight;
  const settings = [
    exif.FNumber && `f/${Number(exif.FNumber.toFixed(1))}`,
    exposure(exif.ExposureTime),
    exif.ISO && `ISO ${Array.isArray(exif.ISO) ? exif.ISO[0] : exif.ISO}`,
    exif.FocalLength && `${Number(exif.FocalLength.toFixed(1))} mm${exif.FocalLength35 ? ` (${exif.FocalLength35} mm equivalent)` : ''}`,
  ].filter(Boolean).join(' · ');
  const keywords = xpText(exif.XPKeywords);

  const details = definitionList([
    ['Format', info.format],
    ['Dimensions', width && height ? `${width} × ${height} pixels` : ''],
    ['Title', xpText(exif.XPTitle) || text.Title],
    ['Description', exif.ImageDescription || text.Description || xpText(exif.XPSubject)],
    ['Comment', userComment(exif.UserComment) || xpText(exif.XPComment) || text.Comment],
    ['Keywords', keywords],
    ['Author', exif.Artist || xpText(exif.XPAuthor) || text.Author],
    ['Copyright', exif.Copyright || text.Copyright],
    ['Taken', taken],
    ['Camera', cameraName],
    ['Lens', [exif.LensMake && !(exif.LensModel ?? '').startsWith(exif.LensMake) ? exif.LensMake : '', exif.LensModel].filter(Boolean).join(' ')],
    ['Settings', settings],
    ['Software', exif.Software || text.Software],
    ['Location', location ? `${location.latitude.toFixed(6)}, ${location.longitude.toFixed(6)}${location.altitude !== null ? ` · ${Math.round(location.altitude)} m altitude` : ''}` : ''],
  ]);

  const ocr = ocrText?.trim();
  const markdown = blocks(
    heading(1, escapeText(name)),
    details ? `${heading(2, 'Metadata')}\n\n${details}` : '*No metadata found in this image.*',
    ocrText !== undefined && (ocr
      ? `${heading(2, 'Text in the image')}\n\n${ocr.split(/\n{2,}/).map((paragraph) => escapeText(paragraph.replace(/\s*\n\s*/g, ' '))).join('\n\n')}`
      : `${heading(2, 'Text in the image')}\n\n*No text was found.*`),
  );
  return { markdown: tidy(markdown), location: Boolean(location) };
}

// ---- Audio -------------------------------------------------------------------------

const ID3_FRAMES = {
  TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album', TPE2: 'albumArtist', TP2: 'albumArtist',
  TCOM: 'composer', TCM: 'composer', TCON: 'genre', TCO: 'genre', TRCK: 'track', TRK: 'track', TPOS: 'disc', TPA: 'disc',
  TYER: 'year', TYE: 'year', TDRC: 'year', TCOP: 'copyright', TCR: 'copyright', TPUB: 'publisher', TPB: 'publisher',
  TBPM: 'bpm', TBP: 'bpm', TEXT: 'lyricist', TXT: 'lyricist', TENC: 'encodedBy', TSSE: 'encoder', TSS: 'encoder', COMM: 'comment', COM: 'comment',
};

function id3Text(data, comment = false) {
  const encoding = data[0];
  let body = data.subarray(1);
  if (comment) body = body.subarray(3); // language
  const decode = (bytes) => {
    if (encoding === 1) return new TextDecoder(bytes[0] === 0xfe ? 'utf-16be' : 'utf-16le').decode(bytes[0] === 0xff || bytes[0] === 0xfe ? bytes.subarray(2) : bytes);
    if (encoding === 2) return new TextDecoder('utf-16be').decode(bytes);
    if (encoding === 3) return utf8.decode(bytes);
    return latin1.decode(bytes);
  };
  if (comment) {
    // A short description, then the comment itself.
    const wide = encoding === 1 || encoding === 2;
    let split = -1;
    for (let i = 0; i < body.length - (wide ? 1 : 0); i += wide ? 2 : 1) {
      if (body[i] === 0 && (!wide || body[i + 1] === 0)) { split = i; break; }
    }
    if (split >= 0) body = body.subarray(split + (wide ? 2 : 1));
  }
  return decode(body).replace(/\0+$/, '').split('\0').filter(Boolean).join(', ').trim();
}

const synchsafe = (bytes, at) => (bytes[at] << 21) | (bytes[at + 1] << 14) | (bytes[at + 2] << 7) | bytes[at + 3];

/** Tags from an ID3v2 header at the start of an MP3 (or AAC/WAV in some tools). */
export function readId3(bytes) {
  const tags = {};
  if (bytes.length < 10 || ascii(bytes, 0, 3) !== 'ID3') return tags;
  const version = bytes[3];
  const size = synchsafe(bytes, 6);
  const end = Math.min(bytes.length, 10 + size);
  let pos = 10;
  if (bytes[5] & 0x40 && version >= 3) pos += version === 4 ? synchsafe(bytes, pos) : (new DataView(bytes.buffer, bytes.byteOffset).getUint32(pos) + 4);
  const idLength = version === 2 ? 3 : 4;
  const headerLength = version === 2 ? 6 : 10;
  while (pos + headerLength <= end) {
    const id = ascii(bytes, pos, idLength);
    if (!/^[A-Z0-9]+$/.test(id)) break;
    let frameSize;
    if (version === 2) frameSize = (bytes[pos + 3] << 16) | (bytes[pos + 4] << 8) | bytes[pos + 5];
    else if (version === 4) frameSize = synchsafe(bytes, pos + 4);
    else frameSize = new DataView(bytes.buffer, bytes.byteOffset).getUint32(pos + 4);
    const data = bytes.subarray(pos + headerLength, pos + headerLength + frameSize);
    const key = ID3_FRAMES[id];
    if (key && !tags[key] && data.length > 1) {
      const value = id3Text(data, key === 'comment');
      if (value) tags[key] = value;
    }
    pos += headerLength + frameSize;
  }
  return tags;
}

/** Tags from an ID3v1 block at the end of an MP3. */
export function readId3v1(bytes) {
  if (bytes.length < 128) return {};
  const tag = bytes.subarray(bytes.length - 128);
  if (ascii(tag, 0, 3) !== 'TAG') return {};
  const field = (start, length) => latin1.decode(tag.subarray(start, start + length)).replace(/\0[\s\S]*$/, '').trim();
  return { title: field(3, 30), artist: field(33, 30), album: field(63, 30), year: field(93, 4), comment: field(97, 28) };
}

const VORBIS_KEYS = {
  TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist', COMPOSER: 'composer', GENRE: 'genre',
  TRACKNUMBER: 'track', DISCNUMBER: 'disc', DATE: 'year', COPYRIGHT: 'copyright', ORGANIZATION: 'publisher', COMMENT: 'comment',
  DESCRIPTION: 'comment', LYRICIST: 'lyricist', ENCODER: 'encoder', BPM: 'bpm',
};

/** Vorbis comments (FLAC, Ogg Vorbis, Opus): vendor string, then KEY=value pairs. */
export function readVorbisComment(data) {
  const tags = {};
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 8) return tags;
  let pos = 4 + view.getUint32(0, true);
  if (pos + 4 > data.length) return tags;
  const count = view.getUint32(pos, true);
  pos += 4;
  for (let i = 0; i < count && pos + 4 <= data.length; i += 1) {
    const length = view.getUint32(pos, true);
    const entry = utf8.decode(data.subarray(pos + 4, pos + 4 + length));
    pos += 4 + length;
    const equals = entry.indexOf('=');
    const key = VORBIS_KEYS[entry.slice(0, equals).toUpperCase()];
    if (key && equals > 0) tags[key] = tags[key] ? `${tags[key]}, ${entry.slice(equals + 1)}` : entry.slice(equals + 1);
  }
  return tags;
}

function readFlac(bytes) {
  const out = { tags: {}, info: {} };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 4;
  for (;;) {
    if (pos + 4 > bytes.length) break;
    const header = bytes[pos];
    const type = header & 0x7f;
    const length = (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
    const data = bytes.subarray(pos + 4, pos + 4 + length);
    if (type === 0 && data.length >= 18) {
      const sampleRate = (data[10] << 12) | (data[11] << 4) | (data[12] >> 4);
      const channels = ((data[12] >> 1) & 0x07) + 1;
      const bits = (((data[12] & 1) << 4) | (data[13] >> 4)) + 1;
      const samples = (data[13] & 0x0f) * 2 ** 32 + view.getUint32(pos + 4 + 14);
      out.info = { sampleRate, channels, bits, duration: sampleRate ? samples / sampleRate : undefined };
    } else if (type === 4) {
      out.tags = readVorbisComment(data);
    }
    if (header & 0x80) break;
    pos += 4 + length;
  }
  return out;
}

function readOgg(bytes) {
  // The comment header is the second packet; look for its signature near the start.
  const limit = Math.min(bytes.length, 256 * 1024);
  const haystack = latin1.decode(bytes.subarray(0, limit));
  const opus = haystack.indexOf('OpusTags');
  const vorbis = haystack.indexOf('\x03vorbis');
  const start = opus >= 0 ? opus + 8 : vorbis >= 0 ? vorbis + 7 : -1;
  const tags = start >= 0 ? readVorbisComment(bytes.subarray(start)) : {};
  const head = haystack.indexOf('OpusHead');
  const info = {};
  if (head >= 0) {
    info.channels = bytes[head + 9];
    info.codec = 'Opus';
  } else if (haystack.indexOf('\x01vorbis') >= 0) {
    const at = haystack.indexOf('\x01vorbis') + 7;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    info.channels = bytes[at + 4];
    info.sampleRate = view.getUint32(at + 5, true);
    info.codec = 'Vorbis';
  }
  return { tags, info };
}

function readWav(bytes) {
  const out = { tags: {}, info: {} };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  let byteRate = 0;
  while (pos + 8 <= bytes.length) {
    const id = ascii(bytes, pos, 4);
    const length = view.getUint32(pos + 4, true);
    if (id === 'fmt ' && length >= 16) {
      out.info.channels = view.getUint16(pos + 10, true);
      out.info.sampleRate = view.getUint32(pos + 12, true);
      byteRate = view.getUint32(pos + 16, true);
      out.info.bits = view.getUint16(pos + 22, true);
    } else if (id === 'data' && byteRate) {
      out.info.duration = Math.min(length, bytes.length - pos - 8) / byteRate;
    } else if (id === 'LIST' && ascii(bytes, pos + 8, 4) === 'INFO') {
      const keys = { INAM: 'title', IART: 'artist', IPRD: 'album', ICMT: 'comment', ICRD: 'year', IGNR: 'genre', ICOP: 'copyright', ISFT: 'encoder', ITRK: 'track' };
      let at = pos + 12;
      while (at + 8 <= pos + 8 + length) {
        const key = ascii(bytes, at, 4);
        const size = view.getUint32(at + 4, true);
        if (keys[key]) out.tags[keys[key]] = latin1.decode(bytes.subarray(at + 8, at + 8 + size)).replace(/\0+$/, '').trim();
        at += 8 + size + (size & 1);
      }
    } else if ((id === 'id3 ' || id === 'ID3 ')) {
      Object.assign(out.tags, readId3(bytes.subarray(pos + 8, pos + 8 + length)));
    }
    pos += 8 + length + (length & 1);
  }
  return out;
}

const MP4_KEYS = {
  '©nam': 'title', '©ART': 'artist', '©alb': 'album', aART: 'albumArtist', '©wrt': 'composer', '©gen': 'genre',
  '©day': 'year', '©cmt': 'comment', cprt: 'copyright', '©too': 'encoder', '©lyr': null, desc: 'comment',
};

/** Tags (iTunes-style ilst) and duration from an MP4/M4A/MOV. */
function readMp4(bytes) {
  const out = { tags: {}, info: {} };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const walk = (start, end, depth) => {
    let pos = start;
    while (pos + 8 <= end && depth < 8) {
      let size = view.getUint32(pos);
      const type = latin1.decode(bytes.subarray(pos + 4, pos + 8));
      let header = 8;
      if (size === 1 && pos + 16 <= end) {
        size = Number(view.getBigUint64(pos + 8));
        header = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < header || pos + size > end) break;
      if (['moov', 'udta', 'ilst', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) walk(pos + header, pos + size, depth + 1);
      else if (type === 'meta') walk(pos + header + 4, pos + size, depth + 1);
      else if (type === 'mvhd') {
        const version = bytes[pos + header];
        const timescale = view.getUint32(pos + header + (version === 1 ? 20 : 12));
        const duration = version === 1 ? Number(view.getBigUint64(pos + header + 24)) : view.getUint32(pos + header + 16);
        if (timescale) out.info.duration = duration / timescale;
      } else if (type === 'stsd' && !out.info.codec) {
        out.info.codec = latin1.decode(bytes.subarray(pos + header + 12, pos + header + 16)).trim();
      } else if (type in MP4_KEYS || type === 'trkn' || type === 'disk') {
        const dataAt = pos + header;
        if (dataAt + 16 <= pos + size && latin1.decode(bytes.subarray(dataAt + 4, dataAt + 8)) === 'data') {
          const dataSize = view.getUint32(dataAt);
          const payload = bytes.subarray(dataAt + 16, dataAt + dataSize);
          if (type === 'trkn' || type === 'disk') {
            if (payload.length >= 6) {
              const number = (payload[2] << 8) | payload[3];
              const total = (payload[4] << 8) | payload[5];
              if (number) out.tags[type === 'trkn' ? 'track' : 'disc'] = total ? `${number}/${total}` : String(number);
            }
          } else if (MP4_KEYS[type] && !out.tags[MP4_KEYS[type]]) {
            out.tags[MP4_KEYS[type]] = utf8.decode(payload).trim();
          }
        }
      }
      pos += size;
    }
  };
  walk(0, bytes.length, 0);
  return out;
}

/** Reads tags and technical details from an audio (or video) file's bytes. */
export function readAudioMetadata(bytes) {
  const signature = ascii(bytes, 0, 4);
  if (signature === 'fLaC') return { format: 'FLAC', ...readFlac(bytes) };
  if (signature === 'OggS') {
    const result = readOgg(bytes);
    return { format: result.info.codec ? `Ogg ${result.info.codec}` : 'Ogg', ...result };
  }
  if (signature === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return { format: 'WAV', ...readWav(bytes) };
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const brand = ascii(bytes, 8, 4);
    const result = readMp4(bytes);
    const format = /M4A|M4B|M4P/.test(brand) ? 'M4A (AAC)' : brand === 'qt  ' ? 'QuickTime' : 'MP4';
    return { format, ...result };
  }
  if (signature === '\x1aE\xdf\xa3') return { format: 'WebM/Matroska', tags: {}, info: {} };
  const id3 = readId3(bytes);
  const v1 = readId3v1(bytes);
  const tags = { ...Object.fromEntries(Object.entries(v1).filter(([, value]) => value)), ...id3 };
  const isMp3 = ascii(bytes, 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
  return { format: isMp3 ? 'MP3' : (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0 ? 'AAC' : ''), tags, info: {} };
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Markdown for an audio file. `duration` (seconds) can come from the
 * browser when the file itself doesn't say.
 */
export function audioToMarkdown(bytes, { name = 'Audio', duration } = {}) {
  const { format, tags = {}, info = {} } = readAudioMetadata(bytes);
  const seconds = info.duration ?? duration;
  const bitrate = Number.isFinite(seconds) && seconds > 0 ? Math.round((bytes.length * 8) / seconds / 1000) : null;
  const tagList = definitionList([
    ['Title', tags.title], ['Artist', tags.artist], ['Album', tags.album], ['Album artist', tags.albumArtist],
    ['Composer', tags.composer], ['Lyricist', tags.lyricist], ['Genre', tags.genre], ['Year', tags.year],
    ['Track', tags.track], ['Disc', tags.disc], ['BPM', tags.bpm], ['Publisher', tags.publisher],
    ['Copyright', tags.copyright], ['Comment', tags.comment],
  ]);
  const technical = definitionList([
    ['Format', format],
    ['Duration', formatDuration(seconds)],
    ['Sample rate', info.sampleRate ? `${(info.sampleRate / 1000).toLocaleString('en', { maximumFractionDigits: 1 })} kHz` : ''],
    ['Channels', info.channels ? { 1: 'Mono', 2: 'Stereo' }[info.channels] ?? String(info.channels) : ''],
    ['Bit depth', info.bits ? `${info.bits}-bit` : ''],
    ['Average bitrate', bitrate ? `${bitrate} kbps` : ''],
    ['Encoder', tags.encoder || tags.encodedBy],
  ]);
  const markdown = blocks(
    heading(1, escapeText(tags.title || name)),
    tagList ? `${heading(2, 'Tags')}\n\n${tagList}` : '',
    technical ? `${heading(2, 'Details')}\n\n${technical}` : '',
  );
  return { markdown: tidy(markdown) };
}
