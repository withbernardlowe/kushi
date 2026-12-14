import { nameOf, splitExtension } from "./note-path.ts";

/** The files an embed draws as images: MIME type by extension, in lower case. */
const IMAGE_MIME_TYPES: ReadonlyMap<string, string> = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
]);

/**
 * The MIME type of the image the file at `path` holds, told by its
 * extension (a name before the dot, case aside), or undefined when it is
 * not an image. An SVG is drawn only with its own.
 */
export const imageMimeTypeOf = (path: string): string | undefined =>
  IMAGE_MIME_TYPES.get(splitExtension(nameOf(path))[1].slice(1).toLowerCase());

/** Whether `path` names an image, by its extension. */
export const isImagePath = (path: string): boolean => imageMimeTypeOf(path) !== undefined;
