// Test images made byte by byte: a PNG of one colour, with the zlib and
// checksum pieces it needs. No canvas, so making one never waits on the
// browser.

/** The CRC-32 table PNG chunks are checked with. */
const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

/** The CRC-32 of `bytes`, as PNG chunks carry it. */
export const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** The Adler-32 checksum of `bytes`, as a zlib stream ends with. */
export const adler32 = (bytes: Uint8Array): number => {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
};

/** Writes `parts` one after another into one array. */
const joined = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all;
};

const uint32 = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

/** A PNG chunk: its length, type, data, and the CRC of type and data. */
const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const typed = joined([new TextEncoder().encode(type), data]);
  return joined([uint32(data.length), typed, uint32(crc32(typed))]);
};

/** `data` as a zlib stream of stored (uncompressed) deflate blocks. */
const zlibStored = (data: Uint8Array): Uint8Array => {
  const BLOCK = 0xffff;
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  for (let start = 0; start < data.length || start === 0; start += BLOCK) {
    const block = data.subarray(start, start + BLOCK);
    const last = start + BLOCK >= data.length ? 1 : 0;
    const { length } = block;
    blocks.push(
      new Uint8Array([last, length & 0xff, length >>> 8, ~length & 0xff, (~length >>> 8) & 0xff]),
      block,
    );
  }
  blocks.push(uint32(adler32(data)));
  return joined(blocks);
};

/**
 * A PNG `width` by `height`, filled with one colour (black when none is
 * given). Made at once rather than with the canvas: under load, a test
 * waiting on the canvas to encode a PNG (`convertToBlob`, then reading the
 * blob's bytes) timed out, the wait stuck somewhere in that encoding (#143).
 */
export const solidPng = (
  width: number,
  height: number,
  [red, green, blue]: readonly [number, number, number] = [0, 0, 0],
): Uint8Array<ArrayBuffer> => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  // Bit depth 8, colour type 2 (RGB); compression, filter and interlace 0.
  header.set([8, 2, 0, 0, 0], 8);
  const row = 1 + width * 3;
  const pixels = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    // Each row starts with filter type 0 (none), already 0.
    for (let x = 0; x < width; x++) pixels.set([red, green, blue], y * row + 1 + x * 3);
  }
  return joined([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlibStored(pixels)),
    chunk("IEND", new Uint8Array()),
  ]);
};
