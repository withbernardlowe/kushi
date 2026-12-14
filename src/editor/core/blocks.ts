import { panic } from "../../lib/result/index.ts";
import type { NoteText } from "./note-text.ts";

/** Which line of a multi-line block a line is: its opening line, content, or closing line. */
export type BlockPart = "open" | "content" | "close";

/** A block that spans several lines: a code block, or the frontmatter at the top of a note. */
export type BlockKind = "code-block" | "frontmatter";

/**
 * A line's place in a block that spans several lines. Whether a line is in
 * one depends on the lines around it, so it is found by scanning the whole
 * note (`scanBlocks`); everything else about a line depends only on its text.
 */
export type BlockLine = { readonly block: BlockKind; readonly part: BlockPart };

/** Whether two lines have the same place in a block (or are both outside any). */
export const sameBlockLine = (a: BlockLine | undefined, b: BlockLine | undefined): boolean =>
  a?.block === b?.block && a?.part === b?.part;

/** The first line of a note that opens frontmatter: `---`, then only spaces or tabs. */
const FRONTMATTER_OPENING = /^---[ \t]*$/;

/** A line that closes frontmatter: `---` or `...`, then only spaces or tabs. */
const FRONTMATTER_CLOSING = /^(?:---|\.\.\.)[ \t]*$/;

/**
 * The line that closes the note's frontmatter, or undefined when the note
 * has none: its first line must open it, and a later line must close it.
 */
const frontmatterClose = (texts: readonly string[]): number | undefined => {
  if (!FRONTMATTER_OPENING.test(texts[0] ?? "")) return undefined;
  const close = texts.findIndex((text, index) => index > 0 && FRONTMATTER_CLOSING.test(text));
  return close === -1 ? undefined : close;
};

/**
 * A code block's opening line, as CommonMark has it: up to three spaces of
 * indent, then three or more backticks or tildes, then the info string (the
 * language name), which for backticks cannot contain a backtick.
 */
const OPENING = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;

/** A line that can close a code block: up to three spaces, the run, then only spaces or tabs. */
const CLOSING = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

type Fence = { readonly char: string; readonly length: number };

const openingOf = (text: string): Fence | undefined => {
  const match = OPENING.exec(text);
  const run = match?.[1] ?? match?.[2];
  return run === undefined ? undefined : { char: run.charAt(0), length: run.length };
};

const closingOf = (text: string): Fence | undefined => {
  const run = CLOSING.exec(text)?.[1];
  return run === undefined ? undefined : { char: run.charAt(0), length: run.length };
};

const closes = (closing: Fence | undefined, opening: Fence): boolean =>
  closing !== undefined && closing.char === opening.char && closing.length >= opening.length;

/**
 * Which block each line of `note` is in, if any, in one pass over the note.
 *
 * Frontmatter runs from a `---` on the note's first line to the first later
 * line that is `---` or `...`; a `---` anywhere else is a divider. Without
 * its closing line there is no frontmatter (ADR 0005), so typing `---` on
 * the first line does not change how the rest of the note is drawn. Nothing
 * inside it is parsed, and code blocks are looked for only after it.
 *
 * A code block runs from an opening line to the first line after it that
 * closes it: the same character, at least as many. Unlike CommonMark, an
 * opening that is never closed is not a block (ADR 0005), so typing ``` does
 * not turn the rest of the note into code; the line stays ordinary text and
 * the lines after it are scanned as usual.
 */
export const scanBlocks = (note: NoteText): readonly (BlockLine | undefined)[] => {
  const cached = scanned.get(note);
  if (cached !== undefined) return cached;
  const blocks = scanUncached(note);
  scanned.set(note, blocks);
  return blocks;
};

/**
 * Each note's blocks, kept while the note lives: notes are immutable, and
 * drawing, caret moves and edit intents all ask for the same note's blocks.
 */
const scanned = new WeakMap<NoteText, readonly (BlockLine | undefined)[]>();

const scanUncached = (note: NoteText): readonly (BlockLine | undefined)[] => {
  const texts = note.lines.map((line) => line.text);
  const closings = texts.map(closingOf);
  // The longest closing run of each character after each line, so an
  // unclosed opening is known at once and the scan stays linear.
  const longestAfter: Fence[][] = [];
  let backticks = 0;
  let tildes = 0;
  for (let index = texts.length - 1; index >= 0; index--) {
    longestAfter[index] = [
      { char: "`", length: backticks },
      { char: "~", length: tildes },
    ];
    const closing = closings[index];
    if (closing?.char === "`") backticks = Math.max(backticks, closing.length);
    if (closing?.char === "~") tildes = Math.max(tildes, closing.length);
  }
  const closedLater = (index: number, opening: Fence): boolean =>
    longestAfter[index]?.some((longest) => closes(longest, opening)) ?? false;

  const blocks: (BlockLine | undefined)[] = texts.map(() => undefined);
  let index = 0;
  const frontmatter = frontmatterClose(texts);
  if (frontmatter !== undefined) {
    blocks[0] = { block: "frontmatter", part: "open" };
    for (let content = 1; content < frontmatter; content++) {
      blocks[content] = { block: "frontmatter", part: "content" };
    }
    blocks[frontmatter] = { block: "frontmatter", part: "close" };
    index = frontmatter + 1;
  }
  while (index < texts.length) {
    const opening = openingOf(texts[index] ?? "");
    if (opening === undefined || !closedLater(index, opening)) {
      index++;
      continue;
    }
    let close = index + 1;
    while (!closes(closings[close], opening)) close++;
    blocks[index] = { block: "code-block", part: "open" };
    for (let content = index + 1; content < close; content++) {
      blocks[content] = { block: "code-block", part: "content" };
    }
    blocks[close] = { block: "code-block", part: "close" };
    index = close + 1;
  }
  return blocks;
};

/**
 * The raw text inside the code block whose opening line is `open`, without
 * its opening and closing lines, keeping the note's line endings between its
 * lines. Panics when no code block opens there.
 */
export const codeBlockContent = (note: NoteText, open: number): string => {
  const blocks = scanBlocks(note);
  const opening = blocks[open];
  if (opening?.block !== "code-block" || opening.part !== "open") {
    panic(`no code block opens at line ${open}`);
  }
  const close = blocks.findIndex(
    (block, index) => index > open && block?.block === "code-block" && block.part === "close",
  );
  return note.lines
    .slice(open + 1, close)
    .map((line, index, lines) => line.text + (index < lines.length - 1 ? line.ending : ""))
    .join("");
};
