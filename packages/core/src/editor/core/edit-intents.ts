import { panic, unreachable } from "../../lib/result/index.ts";
import { scanBlocks } from "./blocks.ts";
import { boxCharOf } from "./line-description.ts";
import { linkCompletion } from "./link-completion.ts";
import { itemMarksOf, reindentItems, taskBoxOf } from "./list-editing.ts";
import { type NoteText, type Line, type LineEnding, lineAt, parseNoteText } from "./note-text.ts";
import {
  caret,
  comparePositions,
  isCollapsed,
  orderedRange,
  type Position,
  type Selection,
} from "./selection.ts";

/** Everything the editor knows about a note being edited: its text and where the selection is. */
export type EditorState = { readonly note: NoteText; readonly selection: Selection };

/** An editing intent, independent of the keys or events that produced it. */
export type EditIntent =
  /**
   * Typing or pasting: replaces the selection. Newlines in `text` (LF or CRLF)
   * start new lines that take the note's own line ending.
   */
  | { readonly _tag: "InsertText"; readonly text: string }
  /**
   * Pasting plain text. A single URL pasted over a selection within one line
   * links the selected text to it, `[text](url)`; anything else is inserted
   * as `InsertText` would.
   */
  | { readonly _tag: "Paste"; readonly text: string }
  /**
   * Enter: one newline, a line break within the paragraph. In a list item it
   * starts the next item; on an empty item it removes the marker instead.
   */
  | { readonly _tag: "InsertLineBreak" }
  /**
   * Shift+Enter: one newline. In a list item (quoted or not) the new line
   * stays in the item, indented so its text lines up with the item's;
   * anywhere else, a plain quote line included, it is just a newline.
   */
  | { readonly _tag: "InsertBreakInItem" }
  /**
   * Tab and Shift+Tab: one level more or less of indent for the list items
   * the selection touches, and the lines that continue them. Nothing changes
   * when it touches no item; see `indentsItems`.
   */
  | { readonly _tag: "IndentItem" }
  | { readonly _tag: "OutdentItem" }
  /**
   * Clicking a task's box: checks or unchecks the task on `line`, swapping
   * the one character in its box (a space and an `x`). The selection stays
   * where it was. Nothing changes when the line is not a task.
   */
  | { readonly _tag: "ToggleTask"; readonly line: number }
  /** Backspace: the selection, or the grapheme before the caret. */
  | { readonly _tag: "DeleteBackward" }
  /** Delete: the selection, or the grapheme after the caret. */
  | { readonly _tag: "DeleteForward" }
  /** Cut, or anything else that removes just the selection. */
  | { readonly _tag: "DeleteSelection" }
  /**
   * Picking a link suggestion: the link name typed after `[[` becomes
   * `text`, the link is closed with `]]` and the caret goes after it (see
   * `linkCompletion`). Nothing changes when no link name is at the caret.
   */
  | { readonly _tag: "CompleteLink"; readonly text: string };

/**
 * Which lines an edit touched: lines `from` to `from + removed` of the old
 * note were replaced by lines `from` to `from + inserted` of the new one.
 * Every other line is unchanged, so the view redraws only these.
 */
export type LineChange = {
  readonly from: number;
  readonly removed: number;
  readonly inserted: number;
};

export type Edit = { readonly state: EditorState; readonly change: LineChange };

/** A state for `text`, with the caret at the start unless a selection is given. */
export const createState = (text: string, selection: Selection = caret(0, 0)): EditorState => {
  const note = parseNoteText(text);
  return { note, selection: checkedSelection(note, selection) };
};

/**
 * Moves the selection without changing the text, for example after the
 * browser moved the caret. A position outside the note is a defect.
 */
export const setSelection = (state: EditorState, selection: Selection): EditorState => ({
  note: state.note,
  selection: checkedSelection(state.note, selection),
});

/** Selects the whole note, from its start to the end of its last line. */
export const selectAll = (state: EditorState): EditorState => {
  const last = state.note.lines.length - 1;
  return setSelection(state, {
    anchor: { line: 0, column: 0 },
    focus: { line: last, column: lineAt(state.note, last).text.length },
  });
};

export const applyEditIntent = (state: EditorState, intent: EditIntent): Edit => {
  const { note, selection } = state;
  const { start, end } = orderedRange(selection);
  switch (intent._tag) {
    case "InsertText":
      return replaceRange(note, start, end, intent.text);
    case "Paste":
      return replaceRange(note, start, end, pastedText(state, intent.text));
    case "InsertLineBreak":
      return continueItem(note, start, end);
    case "InsertBreakInItem":
      return breakInItem(note, start, end);
    case "IndentItem":
      return reindent(state, 1);
    case "OutdentItem":
      return reindent(state, -1);
    case "ToggleTask":
      return toggleTask(state, intent.line);
    case "DeleteSelection":
      return replaceRange(note, start, end, "");
    case "DeleteBackward":
      return isCollapsed(selection)
        ? deleteRange(state, positionBefore(note, start), start)
        : replaceRange(note, start, end, "");
    case "DeleteForward":
      return isCollapsed(selection)
        ? deleteRange(state, start, positionAfter(note, start))
        : replaceRange(note, start, end, "");
    case "CompleteLink":
      return completeLink(state, intent.text);
    default:
      return unreachable(intent);
  }
};

const completeLink = (state: EditorState, text: string): Edit => {
  const completion = linkCompletion(state, text);
  return completion === undefined
    ? unchanged(state)
    : replaceRange(state.note, completion.from, completion.to, completion.text);
};

/**
 * Whether Tab and Shift+Tab change the indent here: the selection touches a
 * list item. Elsewhere Tab is left to the browser, which moves the focus.
 */
export const indentsItems = (state: EditorState): boolean => {
  const { start, end } = orderedRange(state.selection);
  return reindentItems(state.note, start.line, end.line, 1) !== undefined;
};

/** The raw text the selection covers, line endings included; empty for a caret. */
export const selectedText = (state: EditorState): string => {
  const { start, end } = orderedRange(state.selection);
  const lines = state.note.lines.slice(start.line, end.line + 1);
  return lines
    .map((line, i) => {
      const from = i === 0 ? start.column : 0;
      return i === lines.length - 1
        ? line.text.slice(from, end.column)
        : line.text.slice(from) + line.ending;
    })
    .join("");
};

/** A pasted URL: `http://` or `https://`, then no whitespace. */
const PASTED_URL = /^https?:\/\/\S+$/;

/**
 * What pasting `text` writes in place of the selection: a link around the
 * selected text when `text` is a single URL and the selection is a
 * non-empty part of one line outside a code block, otherwise `text` itself.
 * Only within one line, because links are found line by line: a link whose
 * text spans lines would never be drawn as one.
 */
const pastedText = (state: EditorState, text: string): string => {
  const { start, end } = orderedRange(state.selection);
  const url = text.trim();
  if (isCollapsed(state.selection) || start.line !== end.line || !PASTED_URL.test(url)) {
    return text;
  }
  // Only now scan the whole note, so ordinary pastes stay cheap.
  if (scanBlocks(state.note)[start.line] !== undefined) return text;
  return `[${selectedText(state)}](${linkDestination(url)})`;
};

/**
 * A URL as a link destination. Bare, unless its parentheses do not balance
 * (or it holds `<` or `>`), which would end the link early: then in `<` `>`.
 * The spec only asks for `[text](url)`; without the `<` `>` such a URL
 * would leave a broken link, so this goes a step further on purpose.
 */
const linkDestination = (url: string): string => {
  let depth = 0;
  for (const char of url) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth < 0 || char === "<" || char === ">") break;
  }
  return depth === 0 && !/[<>]/.test(url)
    ? url
    : `<${url.replaceAll(/[<>]/g, encodeURIComponent)}>`;
};

const unchanged = (state: EditorState): Edit => ({
  state,
  change: { from: state.selection.focus.line, removed: 0, inserted: 0 },
});

const deleteRange = (state: EditorState, start: Position, end: Position): Edit =>
  comparePositions(start, end) === 0 ? unchanged(state) : replaceRange(state.note, start, end, "");

/** Replaces the text from `start` to `end` with `text` and puts the caret after it. */
const replaceRange = (note: NoteText, start: Position, end: Position, text: string): Edit => {
  const before = lineAt(note, start.line).text.slice(0, start.column);
  const endLine = lineAt(note, end.line);
  const after = endLine.text.slice(end.column);
  const pieces = text.split(/\r\n|\n/);
  const ending = preferredEnding(note);
  const lastIndex = pieces.length - 1;
  const replacement: Line[] = pieces.map((piece, i) => ({
    text: (i === 0 ? before : "") + piece + (i === lastIndex ? after : ""),
    ending: i === lastIndex ? endLine.ending : ending,
  }));
  const lines = note.lines.toSpliced(start.line, end.line - start.line + 1, ...replacement);
  const lastPiece = pieces[lastIndex] ?? "";
  const column = lastPiece.length + (lastIndex === 0 ? before.length : 0);
  return {
    state: { note: { lines }, selection: caret(start.line + lastIndex, column) },
    change: { from: start.line, removed: end.line - start.line + 1, inserted: pieces.length },
  };
};

/**
 * The text of the line the selection leaves behind once it is deleted, and
 * the item marks that line starts with.
 */
const joinedLine = (note: NoteText, start: Position, end: Position) => {
  const text =
    lineAt(note, start.line).text.slice(0, start.column) +
    lineAt(note, end.line).text.slice(end.column);
  return { text, marks: itemMarksOf(note, start.line, text) };
};

/**
 * Enter: replaces the selection with a newline that starts the next item.
 * Before an item's content the newline just pushes the item down a line.
 */
const continueItem = (note: NoteText, start: Position, end: Position): Edit => {
  const { text, marks } = joinedLine(note, start, end);
  const newline = preferredEnding(note);
  if (marks?.nextItem === undefined) return replaceRange(note, start, end, newline);
  if (/^[ \t]*$/.test(text.slice(marks.contentFrom))) {
    // An empty item: Enter takes its marks away, leaving the list or quote.
    const lineEnd = { line: end.line, column: lineAt(note, end.line).text.length };
    return replaceRange(note, { line: start.line, column: 0 }, lineEnd, marks.leftAs);
  }
  if (start.column < marks.contentFrom) return replaceRange(note, start, end, newline);
  return replaceRange(note, start, end, newline + marks.nextItem);
};

/** Shift+Enter: replaces the selection with a newline that stays inside the item. */
const breakInItem = (note: NoteText, start: Position, end: Position): Edit => {
  const { marks } = joinedLine(note, start, end);
  const newline = preferredEnding(note);
  if (marks?.breakIndent === undefined || start.column < marks.contentFrom) {
    return replaceRange(note, start, end, newline);
  }
  return replaceRange(note, start, end, newline + marks.breakIndent);
};

/**
 * Changes the character in the box of the task on `line`, keeping the
 * selection: an open task becomes done, a done or cancelled one open.
 */
const toggleTask = (state: EditorState, line: number): Edit => {
  const task = taskBoxOf(state.note, line);
  if (task === undefined) return unchanged(state);
  const { text, ending } = lineAt(state.note, line);
  const inside = task.box.from + 1;
  const toggled =
    text.slice(0, inside) +
    boxCharOf(task.state === "open" ? "done" : "open") +
    text.slice(inside + 1);
  return {
    state: {
      note: { lines: state.note.lines.toSpliced(line, 1, { text: toggled, ending }) },
      selection: state.selection,
    },
    change: { from: line, removed: 1, inserted: 1 },
  };
};

/** Tab (1) or Shift+Tab (-1): the selection keeps its place in the text that moved. */
const reindent = (state: EditorState, direction: 1 | -1): Edit => {
  const { note, selection } = state;
  const { start, end } = orderedRange(selection);
  const reindented = reindentItems(note, start.line, end.line, direction);
  if (reindented === undefined) return unchanged(state);
  const lines = note.lines.map((line, index) => {
    const changed = reindented[index - start.line];
    return changed === undefined ? line : { text: changed.text, ending: line.ending };
  });
  const moved = ({ line, column }: Position): Position => ({
    line,
    column: Math.max(0, column + (reindented[line - start.line]?.shift ?? 0)),
  });
  return {
    state: {
      note: { lines },
      selection: { anchor: moved(selection.anchor), focus: moved(selection.focus) },
    },
    change: { from: start.line, removed: reindented.length, inserted: reindented.length },
  };
};

/** The line ending new lines get: the first one the note uses, or LF for a one-line note. */
const preferredEnding = (note: NoteText): LineEnding =>
  note.lines.find((line) => line.ending !== "")?.ending ?? "\n";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Grapheme boundaries of `text`, including 0 and `text.length`. */
const boundaries = (text: string): number[] => [
  ...Array.from(graphemes.segment(text), (segment) => segment.index),
  text.length,
];

/** One grapheme back, or the end of the previous line from a line's start. */
export const positionBefore = (note: NoteText, position: Position): Position => {
  if (position.column > 0) {
    const text = lineAt(note, position.line).text;
    const column = boundaries(text).findLast((boundary) => boundary < position.column) ?? 0;
    return { line: position.line, column };
  }
  if (position.line === 0) return position;
  return { line: position.line - 1, column: lineAt(note, position.line - 1).text.length };
};

/** One grapheme forward, or the start of the next line from a line's end. */
export const positionAfter = (note: NoteText, position: Position): Position => {
  const text = lineAt(note, position.line).text;
  if (position.column < text.length) {
    const column = boundaries(text).find((boundary) => boundary > position.column) ?? text.length;
    return { line: position.line, column };
  }
  if (position.line === note.lines.length - 1) return position;
  return { line: position.line + 1, column: 0 };
};

const checkedSelection = (note: NoteText, selection: Selection): Selection => {
  for (const { line, column } of [selection.anchor, selection.focus]) {
    const text = lineAt(note, line).text;
    if (!Number.isInteger(column) || column < 0 || column > text.length) {
      panic(`column ${column} is outside line ${line} (${text.length} code units)`);
    }
  }
  return selection;
};
