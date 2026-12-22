// Thumbnails (縮圖): the one size there is, and which files have none. The
// Worker makes them with Cloudflare Images; the in-memory server, which
// cannot scale an image, makes a square of one colour instead. Both ask
// `canHaveThumbnail` first, so they agree on which files have none.
import type { ContentHash } from "./protocol.ts";

/** A thumbnail's width and height, in pixels. The image is cropped to fill it. */
export const THUMBNAIL_SIZE = 160;

/** The largest image Cloudflare Images takes from a Worker, in bytes: 20 MB. */
export const MAX_THUMBNAIL_SOURCE_BYTES = 20_000_000;

/** How many of a file's first bytes `canHaveThumbnail` looks at. */
export const THUMBNAIL_HEAD_BYTES = 12;

/** The brands of an ISO media file ("ftyp") that say HEIC, rather than AVIF or a video. */
const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"]);

/** Whether a file starting with `head` is an image Cloudflare Images scales, whatever its name. */
const isScalable = (head: Uint8Array): boolean => {
  const text = String.fromCharCode(...head.subarray(0, THUMBNAIL_HEAD_BYTES));
  return (
    text.startsWith("\x89PNG\r\n\x1a\n") ||
    text.startsWith("\xff\xd8\xff") ||
    text.startsWith("GIF8") ||
    (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") ||
    text.startsWith("II*\0") ||
    text.startsWith("MM\0*") ||
    (text.slice(4, 8) === "ftyp" && HEIC_BRANDS.has(text.slice(8, 12)))
  );
};

/**
 * Whether a file of `size` bytes starting with `head` may have a thumbnail:
 * not when it is too large, an SVG (Images does not scale one), an AVIF
 * (Enterprise only), or no image. One that may can still turn out broken.
 */
export const canHaveThumbnail = (head: Uint8Array, size: number): boolean =>
  size <= MAX_THUMBNAIL_SOURCE_BYTES && isScalable(head);

/**
 * A thumbnail for tests, of the image whose hash is `hash`: a WebP of the
 * right size and one colour, the first three bytes of the hash, so images
 * that differ have thumbnails that do.
 */
export const plainThumbnail = (hash: ContentHash): Uint8Array<ArrayBuffer> => {
  // A lossless WebP (VP8L), its bits lowest first. Each prefix code has one
  // symbol, which takes no bits, so the pixels themselves take none.
  const bits: number[] = [];
  const put = (value: number, count: number) => {
    for (let bit = 0; bit < count; bit += 1) bits.push((value >> bit) & 1);
  };
  put(THUMBNAIL_SIZE - 1, 14);
  put(THUMBNAIL_SIZE - 1, 14);
  // No alpha, version 0; no transform, no colour cache, one group of codes.
  put(0, 1 + 3 + 3);
  const colour = (at: number) => Number.parseInt(hash.slice(at * 2, at * 2 + 2), 16);
  for (const symbol of [colour(1), colour(0), colour(2), 255]) {
    // A simple code, of one symbol, of 8 bits.
    put(0b101, 3);
    put(symbol, 8);
  }
  // The distances' code: simple, of one symbol, 0, of 1 bit.
  put(0b0001, 4);
  const data = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, at) => {
    data[at >> 3] = (data[at >> 3] ?? 0) | (bit << (at & 7));
  });

  const ascii = (text: string) => Array.from(text, (letter) => letter.charCodeAt(0));
  const uint32 = (value: number) => [0, 8, 16, 24].map((shift) => (value >> shift) & 0xff);
  const chunk = [0x2f, ...data];
  const padded = chunk.length % 2 === 0 ? chunk : [...chunk, 0];
  return Uint8Array.from([
    ...ascii("RIFF"),
    ...uint32(12 + padded.length),
    ...ascii("WEBPVP8L"),
    ...uint32(chunk.length),
    ...padded,
  ]);
};
