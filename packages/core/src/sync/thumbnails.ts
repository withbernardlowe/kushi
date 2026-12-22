// Thumbnails (縮圖): the one size there is, and which files have none. The
// Worker makes them with Cloudflare Images; the in-memory server, which
// cannot scale an image, makes a square of one colour instead. Both ask
// `canHaveThumbnail` first, so they agree on which files have none.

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
