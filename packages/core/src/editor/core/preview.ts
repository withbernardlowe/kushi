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
import { type BlockLine, scanBlocks } from "./blocks.ts";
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

/** Stands for an image while its line is read, so what is around it reads as around a character: a link's text, say. */
const IMAGE = "\uFFFC";

/**
 * `text` with each image `description` finds as one `IMAGE`, and each other
 * embed (`![[note]]`) as the link it is without its `!`; undefined when it
 * has neither.
 */
const withoutEmbeds = (text: string, description: LineDescription): string | undefined => {
  const cuts = [
    ...embedsOf(description).map(({ from, to }) => ({ from, to, by: IMAGE })),
    ...(description.fileEmbeds ?? []).map(({ from }) => ({ from, to: from + 1, by: "" })),
  ].toSorted((one, other) => other.from - one.from);
  return cuts.length === 0
    ? undefined
    : cuts.reduce((left, { from, to, by }) => left.slice(0, from) + by + left.slice(to), text);
};

/** What the line `text`, `block` of its note, reads as with its marks and images left out, and whether it is a heading. */
const readingOf = (
  text: string,
  description: LineDescription,
  block: BlockLine | undefined,
): { readonly reading: string; readonly isHeading: boolean } => {
  const plain = withoutEmbeds(text, description);
  const read = plain ?? text;
  const { kind, spans } = plain === undefined ? description : describeLine(plain, undefined, block);
  const reading = spans
    .map((span) => {
      if (span.role === "text") return read.slice(span.from, span.to);
      return span.role === "link-separator" ? " › " : "";
    })
    .join("")
    .replaceAll(IMAGE, "")
    .replaceAll(/\s+/g, " ")
    .trim();
  return { reading, isHeading: kind === "heading" };
};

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
 * a line of images, linked or not, or marks alone.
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
    const { reading, isHeading } = readingOf(line.text, description, blocks[index]);
    const saysName = isHeading && matchKey(reading) === nameKey;
    if (reading !== "" && !saysName) firstLine = reading;
  }
  return { firstLine, image };
};
