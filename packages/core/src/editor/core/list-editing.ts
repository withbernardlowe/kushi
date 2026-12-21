import {
  describeLine,
  isItemLine,
  isListLine,
  type ItemLine,
  type LineDescription,
  type TaskState,
  type TextRange,
} from "./line-description.ts";
import { describeNoteLine, type NoteContext, noteContextOf } from "./note-context.ts";
import type { NoteText } from "./note-text.ts";

/**
 * The marks a line starts with that Enter and Shift+Enter carry onto the
 * next line. Each kind of line that continues (list items, task lines and
 * quotes) adds a case to `itemMarksOf`.
 */
export type ItemMarks = {
  /** Where the line's content starts, after its indent, marker and spaces. */
  readonly contentFrom: number;
  /**
   * What Enter starts the next item with, or undefined when Enter is just a
   * newline here. An item with no content loses its marks instead.
   */
  readonly nextItem: string | undefined;
  /**
   * What an item with no content is left as when Enter takes its marks
   * away: nothing, or the `>`s of the quote a list item is in.
   */
  readonly leftAs: string;
  /**
   * What Shift+Enter starts a new line within the item with, so its text
   * lines up; undefined outside a list item (a plain quote line), where
   * Shift+Enter is just a newline.
   */
  readonly breakIndent: string | undefined;
};

/** Where a line's quote marks end: after its last `>` and the space after it, or 0. */
const quoteEndOf = ({ spans }: LineDescription): number =>
  spans.findLast((span) => span.hangLevel !== undefined)?.to ?? 0;

/** Where an item's marks end: after its marker, or after a task's box. */
const itemMarksEnd = (item: ItemLine): number =>
  item.kind === "task" ? item.box.to : item.marker.to;

/** Where an item's content starts: after the spaces that follow its marker (or its box). */
const itemContentFrom = (item: ItemLine): number => {
  const marksEnd = itemMarksEnd(item);
  return (
    item.spans.find((span) => span.from === marksEnd && span.role === "hanging-space")?.to ??
    marksEnd
  );
};

/**
 * The marks that `text`, standing as line `index` of `note`, continues
 * with, or undefined for a line outside any item or inside a code block.
 * Of `note`, only the lines above `index` and the blocks around it are read.
 */
export const itemMarksOf = (note: NoteText, index: number, text: string): ItemMarks | undefined => {
  const context = noteContextOf(note);
  const description = describeLine(text, context.indentUnit, context.blocks[index]);
  const quoteEnd = quoteEndOf(description);
  if (description.kind === "quote") {
    const marks = text.slice(0, quoteEnd);
    return { contentFrom: quoteEnd, nextItem: marks, leftAs: "", breakIndent: undefined };
  }
  if (description.kind === "list-continuation") {
    const contentFrom =
      description.spans.find((span) => span.role === "hanging-space" && span.from >= quoteEnd)
        ?.to ?? quoteEnd;
    return {
      contentFrom,
      nextItem: nextItemAfterContinuation(note, index, contentFrom),
      leftAs: text.slice(0, quoteEnd),
      breakIndent: text.slice(0, contentFrom),
    };
  }
  if (!isItemLine(description)) return undefined;
  const { marker } = description;
  // Shift+Enter lines a task's next line up as it would a list item's: the box hangs like a marker.
  const breakFrom =
    description.kind === "task" ? description.box.from : itemContentFrom(description);
  return {
    contentFrom: itemContentFrom(description),
    nextItem: nextItemAfter(text, description),
    leftAs: text.slice(0, quoteEnd),
    breakIndent: text.slice(0, marker.from) + blankedOut(text.slice(marker.from, breakFrom)),
  };
};

/**
 * What the item after `text` starts with: its indent, the next marker and
 * the same spaces. After a task, an open one.
 */
const nextItemAfter = (text: string, item: ItemLine): string => {
  const { marker } = item;
  const symbol = text.slice(marker.from, marker.to);
  const next = text.slice(0, marker.from) + (item.ordered ? nextNumber(symbol) : symbol);
  if (item.kind === "list-item") return next + text.slice(marker.to, itemContentFrom(item));
  const afterBox = text.slice(item.box.to, itemContentFrom(item));
  return `${next}${text.slice(marker.to, item.box.from)}[ ]${afterBox === "" ? " " : afterBox}`;
};

/**
 * The box of the task on line `index` of `note`, and the state it holds,
 * or undefined when the line is not a task (or is inside a code block).
 */
export const taskBoxOf = (
  note: NoteText,
  index: number,
): { readonly box: TextRange; readonly state: TaskState } | undefined => {
  const description = describeNoteLine(note, index);
  return description.kind === "task"
    ? { box: description.box, state: description.state }
    : undefined;
};

/**
 * The next item after the item that line `index`, indented by `indent`
 * characters, continues: the nearest item above it that is indented less,
 * through other items, their continuations and blank lines. Undefined when
 * the line continues no item, such as indented text under a paragraph.
 */
const nextItemAfterContinuation = (
  note: NoteText,
  index: number,
  indent: number,
): string | undefined => {
  for (let above = index - 1; above >= 0; above--) {
    const text = note.lines[above]?.text ?? "";
    const description = describeNoteLine(note, above);
    if (isItemLine(description)) {
      if (description.marker.from < indent) return nextItemAfter(text, description);
    } else if (description.kind !== "list-continuation" && description.kind !== "blank") {
      return undefined;
    }
  }
  return undefined;
};

/** The ordered list marker after `marker`: `9)` becomes `10)`. */
const nextNumber = (marker: string): string =>
  `${Number.parseInt(marker.slice(0, -1), 10) + 1}${marker.slice(-1)}`;

/** `text` as whitespace of the same width: tabs stay, everything else becomes a space. */
const blankedOut = (text: string): string => text.replaceAll(/[^\t]/g, " ");

const LEADING_SPACES = /^ */;

/**
 * The text one level of list indent is in `note`: a tab when the first
 * indented item is indented with a tab, else as many spaces as
 * `listIndentUnit` finds (two when nothing is indented yet).
 */
const indentTextOf = (note: NoteText, { indentUnit }: NoteContext): string => {
  for (const [index, { text }] of note.lines.entries()) {
    const description = describeNoteLine(note, index);
    const quoteEnd = quoteEndOf(description);
    if (isItemLine(description) && description.marker.from > quoteEnd) {
      if (text[quoteEnd] === "\t") return "\t";
      break;
    }
  }
  return " ".repeat(indentUnit);
};

/** One line after a change of indent, and how far its text moved (negative when left). */
export type Reindented = { readonly text: string; readonly shift: number };

/**
 * Lines `from` to `to` of `note` indented (`direction` 1) or outdented (-1)
 * by one level, or undefined when none of them is a list item: then Tab is
 * not the editor's to handle. Only items and the lines that continue them
 * move; other lines come back as they are.
 */
export const reindentItems = (
  note: NoteText,
  from: number,
  to: number,
  direction: 1 | -1,
): Reindented[] | undefined => {
  const context = noteContextOf(note);
  const unit = context.indentUnit;
  const touched = note.lines.slice(from, to + 1).map((line) => line.text);
  const descriptions = touched.map((_, i) => describeNoteLine(note, from + i));
  if (!descriptions.some(isItemLine)) return undefined;
  const indent = indentTextOf(note, context);
  return touched.map((text, i) => {
    const description = descriptions[i];
    if (description === undefined || !isListLine(description)) {
      return { text, shift: 0 };
    }
    // In a quote, the indent goes after the `>`s.
    const quoteEnd = quoteEndOf(description);
    const marks = text.slice(0, quoteEnd);
    const rest = text.slice(quoteEnd);
    if (direction === 1) return { text: marks + indent + rest, shift: indent.length };
    const removed = rest.startsWith("\t")
      ? 1
      : Math.min(unit, LEADING_SPACES.exec(rest)?.[0].length ?? 0);
    return { text: marks + rest.slice(removed), shift: -removed };
  });
};
