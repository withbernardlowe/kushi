// Appending (追加): text added at the end of a section (章節) of a note,
// the section a heading (標題) opens, without touching anything else. The
// API and MCP both append through `appendToSection`.
import { err, ok, type Result } from "../../lib/result/index.ts";
import { scanBlocks } from "./blocks.ts";
import { headingMarkEnd, type HeadingLevel } from "./line-description.ts";
import { type Line, parseNoteText } from "./note-text.ts";

/** A heading as asked for: its level and its text, without the `#`s or the spaces around. */
export type Heading = { readonly level: HeadingLevel; readonly text: string };

/** A heading asked for that is not `#` to `######`, a space, then text. */
export class InvalidHeading {
  readonly _tag = "InvalidHeading";
  constructor(readonly heading: string) {}
}

/** What appending gives: the note's new text, and whether it made the note or the heading. */
export type Appended = {
  readonly text: string;
  readonly created: boolean;
  readonly headingAdded: boolean;
};

const LEVELS = [1, 2, 3, 4, 5, 6] as const;

/** A heading's optional closing `#`s, and the spaces before and after them. */
const CLOSING = /(?:^|[ \t])#+[ \t]*$/;

/** `#` to `######`, spaces or tabs, then the heading's text on one line. */
const HEADING = /^(#{1,6})[ \t]+([^\r\n]*)$/;

/** A heading written in Markdown, such as `# records`; spaces around it do not count. */
export const parseHeading = (raw: string): Result<Heading, InvalidHeading> => {
  const match = HEADING.exec(raw.trim());
  const level = LEVELS[(match?.[1]?.length ?? 0) - 1];
  const text = match?.[2]?.replace(CLOSING, "").trim() ?? "";
  return level === undefined || text === "" ? err(new InvalidHeading(raw)) : ok({ level, text });
};

/** The heading's line as appending writes it. */
const headingLine = (heading: Heading): string => `${"#".repeat(heading.level)} ${heading.text}`;

/** `text` with its line breaks written as `eol`, ending with one. */
const asLines = (text: string, eol: string): string =>
  (text.endsWith("\n") ? text : `${text}\n`).replace(/\r?\n/g, eol);

/** The heading on a line outside any block, or undefined when the line is not one. */
const headingOn = (line: string): Heading | undefined => {
  const markEnd = headingMarkEnd(line);
  if (markEnd === undefined) return undefined;
  const level = LEVELS[line.slice(0, markEnd).trim().length - 1];
  const text = line.slice(markEnd).replace(CLOSING, "").trim();
  return level === undefined ? undefined : { level, text };
};

const BLANK = /^[ \t]*$/;

/**
 * Where in `lines` the section `heading` opens ends: the index of its last
 * line that is not blank. Undefined when no line outside a code block or the
 * frontmatter is that heading; the first one counts.
 */
const sectionEnd = (lines: readonly Line[], heading: Heading): number | undefined => {
  const blocks = scanBlocks({ lines });
  const headingAt = (index: number): Heading | undefined =>
    blocks[index] === undefined ? headingOn(lines[index]?.text ?? "") : undefined;
  const start = lines.findIndex((_, index) => {
    const found = headingAt(index);
    return found?.level === heading.level && found.text === heading.text;
  });
  if (start === -1) return undefined;
  let last = start;
  for (let index = start + 1; index < lines.length; index++) {
    const found = headingAt(index);
    if (found !== undefined && found.level <= heading.level) break;
    if (!BLANK.test(lines[index]?.text ?? "")) last = index;
  }
  return last;
};

/**
 * Appends `text` to the section `heading` opens in the note `original`
 * (undefined when there is no note yet), or to the end of the note when no
 * heading is given.
 */
export const appendToSection = (
  original: string | undefined,
  heading: Heading | undefined,
  text: string,
): Appended => {
  const { lines } = parseNoteText(original ?? "");
  // A note's line breaks are the first line's: CRLF stays CRLF.
  const eol = lines[0]?.ending === "\r\n" ? "\r\n" : "\n";
  const appending = asLines(text, eol);
  const head = heading === undefined ? "" : asLines(headingLine(heading), eol);
  if (original === undefined) {
    return { text: head + appending, created: true, headingAdded: heading !== undefined };
  }
  const end = heading === undefined ? undefined : sectionEnd(lines, heading);
  if (end !== undefined) {
    const at = lines
      .slice(0, end + 1)
      .reduce((sum, line) => sum + line.text.length + line.ending.length, 0);
    const inserted = (lines[end]?.ending === "" ? eol : "") + appending;
    return {
      text: original.slice(0, at) + inserted + original.slice(at),
      created: false,
      headingAdded: false,
    };
  }
  // At the end of the note: on a line of its own, and a missing heading after a blank line.
  const lastLine = lines.at(-1)?.text ?? "";
  const lineBreak = lastLine === "" ? "" : eol;
  const blankLine =
    heading === undefined || original === "" || (lastLine === "" && endsBlank(lines)) ? "" : eol;
  return {
    text: original + lineBreak + blankLine + head + appending,
    created: false,
    headingAdded: heading !== undefined,
  };
};

/** Whether the note, ending with a line break, ends with a blank line. */
const endsBlank = (lines: readonly Line[]): boolean =>
  lines.length < 2 || BLANK.test(lines.at(-2)?.text ?? "");
