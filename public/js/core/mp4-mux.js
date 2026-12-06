// A minimal MP4 writer for one H.264 video track, enough for the GIF maker's
// short silent clips. It takes the chunks WebCodecs' VideoEncoder produces
// (in "avc" format, so each chunk is already length-prefixed NAL units) and
// the encoder's avcC description, and writes a "fast start" file: ftyp,
// then moov (the index), then mdat (all samples as one chunk), so players
// and messaging apps can start it before reading the whole file.

const encoder = new TextEncoder();

function box(type, ...parts) {
  const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set(encoder.encode(type), 4);
  let offset = 8;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const fullBox = (type, version, flags, ...parts) => box(type, u8(version), u24(flags), ...parts);

function u8(value) {
  return Uint8Array.of(value);
}

function u16(value) {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value);
  return out;
}

function u24(value) {
  return Uint8Array.of((value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
}

function u32(...values) {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((value, index) => view.setUint32(index * 4, value));
  return out;
}

const zeros = (length) => new Uint8Array(length);

// Identity transformation matrix (16.16 and 2.30 fixed point).
const MATRIX = u32(0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000);

/**
 * Collapses per-sample durations into stts runs: [[count, duration], …].
 */
export function durationRuns(durations) {
  const runs = [];
  for (const duration of durations) {
    const last = runs[runs.length - 1];
    if (last && last[1] === duration) last[0] += 1;
    else runs.push([1, duration]);
  }
  return runs;
}

/**
 * Writes the file. `samples` are { data: Uint8Array, key: boolean,
 * duration } in decode order (the GIF maker's encoder makes no B-frames, so
 * that is also presentation order); durations are in `timescale` units.
 */
export function writeMp4({ width, height, timescale, avcC, samples }) {
  if (!samples.length) throw new Error('No video frames to write.');
  if (!samples[0].key) throw new Error('The first frame must be a key frame.');
  const duration = samples.reduce((sum, sample) => sum + sample.duration, 0);
  const dataSize = samples.reduce((sum, sample) => sum + sample.data.length, 0);

  const ftyp = box('ftyp', encoder.encode('isom'), u32(0x200), encoder.encode('isomiso2avc1mp41'));

  const avc1 = box('avc1',
    zeros(6), u16(1), // reserved, data_reference_index
    zeros(16), // pre_defined, reserved
    u16(width), u16(height),
    u32(0x00480000, 0x00480000, 0), // 72 dpi, reserved
    u16(1), zeros(32), // frame_count, compressorname
    u16(0x0018), Uint8Array.of(0xff, 0xff), // depth, pre_defined = -1
    box('avcC', avcC));
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1);
  const runs = durationRuns(samples.map((sample) => sample.duration));
  const stts = fullBox('stts', 0, 0, u32(runs.length), ...runs.map(([count, delta]) => u32(count, delta)));
  const keys = samples.flatMap((sample, index) => (sample.key ? [index + 1] : []));
  const stss = fullBox('stss', 0, 0, u32(keys.length, ...keys));
  const stsc = fullBox('stsc', 0, 0, u32(1, 1, samples.length, 1));
  const stsz = fullBox('stsz', 0, 0, u32(0, samples.length, ...samples.map((sample) => sample.data.length)));

  // The chunk offset depends on the size of moov, which contains it, so
  // build moov once with a placeholder (the offset is fixed-width) and
  // then again with the real value.
  const buildMoov = (chunkOffset) => {
    const stco = fullBox('stco', 0, 0, u32(1, chunkOffset));
    const stbl = box('stbl', stsd, stts, stss, stsc, stsz, stco);
    const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
    const minf = box('minf', fullBox('vmhd', 0, 1, zeros(8)), dinf, stbl);
    const hdlr = fullBox('hdlr', 0, 0, u32(0), encoder.encode('vide'), zeros(12), encoder.encode('VideoHandler\0'));
    // Language "und", packed as three 5-bit letters.
    const mdhd = fullBox('mdhd', 0, 0, u32(0, 0, timescale, duration), u16(0x55c4), u16(0));
    const mdia = box('mdia', mdhd, hdlr, minf);
    const tkhd = fullBox('tkhd', 0, 3,
      u32(0, 0, 1, 0, duration), zeros(8), // times, track_ID, reserved, duration, reserved
      u16(0), u16(0), u16(0), u16(0), // layer, alternate_group, volume, reserved
      MATRIX, u32(width * 0x10000, height * 0x10000));
    const mvhd = fullBox('mvhd', 0, 0,
      u32(0, 0, timescale, duration, 0x00010000), u16(0x0100), zeros(10), // rate 1.0, volume 1.0
      MATRIX, zeros(24), u32(2)); // pre_defined, next_track_ID
    return box('moov', mvhd, box('trak', tkhd, mdia));
  };
  const moovSize = buildMoov(0).length;
  const moov = buildMoov(ftyp.length + moovSize + 8);

  const out = new Uint8Array(ftyp.length + moov.length + 8 + dataSize);
  out.set(ftyp, 0);
  out.set(moov, ftyp.length);
  let offset = ftyp.length + moov.length;
  new DataView(out.buffer).setUint32(offset, 8 + dataSize);
  out.set(encoder.encode('mdat'), offset + 4);
  offset += 8;
  for (const sample of samples) {
    out.set(sample.data, offset);
    offset += sample.data.length;
  }
  return out;
}
