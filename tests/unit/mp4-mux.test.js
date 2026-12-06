import { test } from 'node:test';
import assert from 'node:assert/strict';
import { durationRuns, writeMp4 } from '../../public/js/core/mp4-mux.js';

/** Parses ISO-BMFF boxes into { type, start, size, body, children } for the container types used here. */
function parse(bytes, start = 0, end = bytes.length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes = [];
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'dinf']);
  let offset = start;
  while (offset < end) {
    const size = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + size);
    boxes.push({ type, start: offset, size, body, children: containers.has(type) ? parse(bytes, offset + 8, offset + size) : [] });
    offset += size;
  }
  assert.equal(offset, end, 'boxes fill their parent exactly');
  return boxes;
}

const find = (boxes, path) => path.split('/').reduce((list, type) => {
  const found = list.find((item) => item.type === type);
  assert.ok(found, `missing ${type}`);
  return found.children.length ? found.children : [found];
}, boxes)[0];

const u32 = (body, offset) => new DataView(body.buffer, body.byteOffset).getUint32(offset);

const sample = (fill, length, key = false) => ({ data: new Uint8Array(length).fill(fill), key, duration: 3750 });

test('collapses equal durations into runs', () => {
  assert.deepEqual(durationRuns([3750, 3750, 3750, 1000, 3750]), [[3, 3750], [1, 1000], [1, 3750]]);
});

test('writes a fast-start MP4 whose index points at its samples', () => {
  const avcC = Uint8Array.of(1, 0x4d, 0x40, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 1, 2, 3, 1, 0, 2, 0x68, 9);
  const samples = [sample(0xaa, 100, true), sample(0xbb, 20), sample(0xcc, 30), sample(0xdd, 40, true)];
  const bytes = writeMp4({ width: 480, height: 270, timescale: 90_000, avcC, samples });
  const boxes = parse(bytes);
  assert.deepEqual(boxes.map((box) => box.type), ['ftyp', 'moov', 'mdat']);

  const mvhd = find(boxes, 'moov/mvhd');
  assert.equal(u32(mvhd.body, 12), 90_000, 'timescale');
  assert.equal(u32(mvhd.body, 16), 4 * 3750, 'duration');
  const tkhd = find(boxes, 'moov/trak/tkhd');
  assert.equal(u32(tkhd.body, tkhd.body.length - 8), 480 << 16);
  assert.equal(u32(tkhd.body, tkhd.body.length - 4), 270 << 16);

  const stbl = 'moov/trak/mdia/minf/stbl';
  const stsd = find(boxes, `${stbl}/stsd`).body;
  assert.equal(String.fromCharCode(...stsd.subarray(12, 16)), 'avc1');
  assert.ok(Buffer.from(stsd).includes(Buffer.concat([Buffer.from('avcC'), Buffer.from(avcC)])));
  const stts = find(boxes, `${stbl}/stts`).body;
  assert.deepEqual([u32(stts, 4), u32(stts, 8), u32(stts, 12)], [1, 4, 3750]);
  const stss = find(boxes, `${stbl}/stss`).body;
  assert.deepEqual([u32(stss, 4), u32(stss, 8), u32(stss, 12)], [2, 1, 4]);
  const stsz = find(boxes, `${stbl}/stsz`).body;
  assert.deepEqual([3, 4, 5, 6].map((n) => u32(stsz, n * 4)), [100, 20, 30, 40]);

  // The chunk offset is where the first sample starts inside mdat.
  const chunkOffset = u32(find(boxes, `${stbl}/stco`).body, 8);
  const mdat = boxes[2];
  assert.equal(chunkOffset, mdat.start + 8);
  assert.equal(bytes[chunkOffset], 0xaa);
  assert.equal(bytes[chunkOffset + 100], 0xbb);
  assert.equal(bytes.at(-1), 0xdd);
});

test('refuses files that would not play', () => {
  assert.throws(() => writeMp4({ width: 2, height: 2, timescale: 90_000, avcC: new Uint8Array(1), samples: [] }));
  assert.throws(() => writeMp4({ width: 2, height: 2, timescale: 90_000, avcC: new Uint8Array(1), samples: [sample(1, 1, false)] }));
});
