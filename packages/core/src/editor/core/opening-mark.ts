/**
 * Opening marks: the hanging source a heading, a task or an unordered list
 * item starts with (see `textOpeningMarkEnd`), drawn as something else
 * until the caret reaches it. How the caret moves through them and through
 * the other hanging text a line can start with, and which lines show theirs.
 */
import { type SpanRole, textOpeningMarkEnd } from "./line-description.ts";
import { describeNoteLine, noteContextOf } from "./note-context.ts";
import { lineCount, lineText, type NoteText } from "./note-text.ts";
import { comparePositions, orderedRange, type Position, type Selection } from "./selection.ts";

/**
 * Where the opening mark of line `line` of `note` ends, or undefined when
 * the line is neither a heading, a task nor an unordered list item. A `#`
 * or `- ` line inside a block (a code block or the frontmatter) has none.
 */
export const openingMarkEnd = (note: NoteText, line: number): number | undefined => {
  const markEnd = textOpeningMarkEnd(lineText(note, line));
  if (markEnd === undefined) return undefined;
  return noteContextOf(note).blocks[line] === undefined ? markEnd : undefined;
};

/** The roles of the spans drawn hanging outside a line's text. */
const HANGING_ROLES: ReadonlySet<SpanRole> = new Set<SpanRole>([
  "heading-mark",
  "line-mark",
  "bullet-mark",
  "task-mark",
  "hanging-space",
]);

/**
 * Where the hanging text line `line` of `note` starts with ends, or 0 when
 * it has none. Wider than its opening mark: a quote's `>`s, an ordered
 * item's number and a continuation line's indent hang too, though they are
 * always drawn as written.
 */
const hangingTextEnd = (note: NoteText, line: number): number => {
  const { spans } = describeNoteLine(note, line);
  const text = spans.find((span) => !HANGING_ROLES.has(span.role));
  return text?.from ?? spans.at(-1)?.to ?? 0;
};

/**
 * Where ArrowLeft (backward) or ArrowRight (forward) moves the caret from
 * `position` when the move ends inside the hanging text a line starts with
 * (up to the start of the line's text): every column of it is one stop, and
 * forward from the end of a line enters the hanging text of the line after
 * it at column 0. Left to the browser, the caret would stop twice at the
 * same column where one piece of hanging text ends and the next starts.
 * Undefined for every other move, which the browser makes.
 */
export const stepInHangingText = (
  note: NoteText,
  position: Position,
  direction: "backward" | "forward",
): Position | undefined => {
  const { line, column } = position;
  const text = lineText(note, line);
  if (direction === "forward" && column === text.length && line + 1 < lineCount(note)) {
    return hangingTextEnd(note, line + 1) > 0 ? { line: line + 1, column: 0 } : undefined;
  }
  const next = direction === "backward" ? column - 1 : column + 1;
  if (next < 0) return undefined;
  const end = hangingTextEnd(note, line);
  return column <= end && next <= end ? { line, column: next } : undefined;
};

/**
 * Where Home moves the caret from `position` on the first visual line of a
 * line with an opening mark: from its text to the start of the text, and from there
 * or from inside the mark to column 0. Undefined when the line has no
 * opening mark.
 */
export const openingMarkLineStart = (note: NoteText, position: Position): number | undefined => {
  const markEnd = openingMarkEnd(note, position.line);
  if (markEnd === undefined) return undefined;
  return position.column > markEnd ? markEnd : 0;
};

/**
 * Whether line `line` of `note` is marked `embedOnly` when described, whose
 * source hides while the caret is elsewhere. Lines without `![` are told
 * apart without describing them.
 */
const isEmbedOnlyLine = (note: NoteText, line: number): boolean =>
  lineText(note, line).includes("![") && describeNoteLine(note, line).embedOnly === true;

/**
 * The lines that show their hidden source: a heading's `#`s instead of the
 * level marker, a task's `- [ ]` instead of the box, an unordered item's
 * `-` instead of the bullet, a line of embeds only's source. A line with an
 * opening mark shows it when its mark has the caret
 * (the selection's focus) in or right after it, or is covered by the
 * selection, even in part; a line of embeds only when the selection
 * reaches onto it at all. In order.
 */
export const linesShowingSource = (note: NoteText, selection: Selection): number[] => {
  const { start, end } = orderedRange(selection);
  const lines: number[] = [];
  for (let line = start.line; line <= end.line; line++) {
    const markEnd = openingMarkEnd(note, line);
    if (markEnd === undefined) {
      if (isEmbedOnlyLine(note, line)) lines.push(line);
      continue;
    }
    const caretInMark = selection.focus.line === line && selection.focus.column <= markEnd;
    const covered =
      comparePositions(start, { line, column: markEnd }) < 0 &&
      comparePositions(end, { line, column: 0 }) > 0;
    if (caretInMark || covered) lines.push(line);
  }
  return lines;
};
