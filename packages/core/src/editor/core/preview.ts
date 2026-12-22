import {
  resolveLink,
  resolveMarkdownDestination,
  type VaultFiles,
} from "../../core/links/index.ts";
import {
  isImagePath,
  matchKey,
  nameOf,
  type NotePath,
  withoutNoteExtension,
} from "../../core/vault/index.ts";
import { scanBlocks } from "./blocks.ts";
import { describeLine, embedsOf, type LineDescription } from "./line-description.ts";
import { type NoteToCheck, withoutBom } from "./link-sources.ts";
import { parseNoteText } from "./note-text.ts";

/** What a note list shows of a note besides its name (預覽). */
export type Preview = {
  /** The first line of the body with text in it, without its Markdown marks. */
  readonly firstLine: string | undefined;
  /** The first image of the vault the note embeds. */
  readonly image: NotePath | undefined;
};

/** What `text` reads as with the marks `description` finds in it, and its images, left out. */
const readingOf = (text: string, description: LineDescription): string =>
  description.spans
    .map((span) => {
      if (span.role === "text") return text.slice(span.from, span.to);
      return span.role === "link-separator" ? " › " : "";
    })
    .join("")
    .replaceAll(/\s+/g, " ")
    .trim();

/** The first image of the vault among the embeds of a line of the note at `writer`. */
const imageIn = (
  files: VaultFiles,
  writer: NotePath,
  description: LineDescription,
): NotePath | undefined => {
  for (const { syntax, target } of embedsOf(description)) {
    if (syntax === "web") continue;
    const resolve = syntax === "wiki" ? resolveLink : resolveMarkdownDestination;
    const path = resolve(files, writer, target);
    // `![[a.png]]` finds a note named `a.png.md` first, which is no image.
    if (path !== undefined && isImagePath(path)) return path;
  }
  return undefined;
};

/**
 * The preview of a note, from its text as read and the files of its vault,
 * which its images are resolved against: `image` can change when `files`
 * does, `firstLine` only with the note.
 *
 * A heading that says the note's name is not its first line, and neither is
 * a line of images or marks alone.
 *
 * Cheap enough to run for each row of a note list: the note is split into
 * lines and its blocks are found once, but a line's inline Markdown is
 * parsed only until the first body line is found, and after it only on lines
 * with a `![`, until an image is. Measured in Node on `noteOf` notes whose only
 * image is on the last line: about 0.1 ms for 10,000 characters and 0.8 ms
 * for 100,000, against 1.4 ms and 9.6 ms to describe every line.
 */
export const previewOf = (files: VaultFiles, { path, text }: NoteToCheck): Preview => {
  const note = parseNoteText(withoutBom(text));
  const blocks = scanBlocks(note);
  const nameKey = matchKey(withoutNoteExtension(nameOf(path)));
  let firstLine: string | undefined;
  let image: NotePath | undefined;
  for (const [index, line] of note.lines.entries()) {
    if (firstLine !== undefined && image !== undefined) break;
    const mayHoldImage = image === undefined && line.text.includes("![");
    if (blocks[index]?.block === "frontmatter" || (firstLine !== undefined && !mayHoldImage)) {
      continue;
    }
    // The list indent unit sets only an item's level, which a preview does not show.
    const description = describeLine(line.text, undefined, blocks[index]);
    if (mayHoldImage) image = imageIn(files, path, description);
    if (firstLine !== undefined) continue;
    const reading = readingOf(line.text, description);
    const saysName = description.kind === "heading" && matchKey(reading) === nameKey;
    if (reading !== "" && !saysName) firstLine = reading;
  }
  return { firstLine, image };
};
