import { panic } from "@kushi/core/lib/result/index.ts";
import {
  applyEditIntent,
  type Edit,
  type EditorState,
  type LineChange,
  lineCount,
  lineText,
  orderedRange,
  type Position,
  setSelection,
} from "@kushi/core/editor/core/index.ts";
import { lineElementsOf, lineTextOf } from "./dom-position.ts";

/**
 * A composition in progress: the lines the browser may be editing, from the
 * selection it started on. Nothing outside these lines changes until it ends.
 */
export type Composition = {
  readonly start: Position;
  readonly end: Position;
  /** How many lines of the note come after the composition's lines. */
  readonly linesAfter: number;
};

export const startComposition = (state: EditorState): Composition => {
  const { start, end } = orderedRange(state.selection);
  return { start, end, linesAfter: lineCount(state.note) - end.line - 1 };
};

/**
 * The edit a composition made to the model, read back from the DOM the
 * browser edited, and which line elements to redraw so the DOM is the
 * model's again. The edit's change counts the model's lines; `redraw`
 * counts the line elements the browser left.
 */
export const endComposition = (
  root: HTMLElement,
  state: EditorState,
  composition: Composition,
): { edit: Edit; redraw: LineChange } => {
  const { start, end, linesAfter } = composition;
  const lineElements = lineElementsOf(root);
  const domLines = lineElements.slice(start.line, lineElements.length - linesAfter);
  if (domLines.length === 0) {
    panic(`a composition on lines ${start.line}-${end.line} left no line elements`);
  }
  const before = linesBetween(state, start.line, end.line).join("\n");
  const after = domLines.map(lineTextOf).join("\n");

  // The browser keeps what was before the selection and what was after it;
  // the composed text is what differs in between.
  const startOffset = start.column;
  const endOffset = before.length - (lineText(state.note, end.line).length - end.column);
  const prefix = Math.min(commonPrefix(before, after), startOffset);
  const suffix = Math.min(
    commonSuffix(before, after),
    before.length - endOffset,
    after.length - prefix,
  );
  const replaced = {
    anchor: positionIn(state, start.line, prefix),
    focus: positionIn(state, start.line, before.length - suffix),
  };
  const text = after.slice(prefix, after.length - suffix);
  const edit = applyEditIntent(setSelection(state, replaced), { _tag: "InsertText", text });
  return {
    edit,
    redraw: {
      from: start.line,
      removed: domLines.length,
      inserted: lineCount(edit.state.note) - linesAfter - start.line,
    },
  };
};

const linesBetween = (state: EditorState, first: number, last: number): string[] =>
  Array.from({ length: last - first + 1 }, (_, index) => lineText(state.note, first + index));

/** The position `offset` code units into the text from the start of line `first`, lines joined by one newline. */
const positionIn = (state: EditorState, first: number, offset: number): Position => {
  let line = first;
  let remaining = offset;
  while (remaining > lineText(state.note, line).length) {
    remaining -= lineText(state.note, line).length + 1;
    line += 1;
  }
  return { line, column: remaining };
};

const commonPrefix = (a: string, b: string): number => {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) length += 1;
  return length;
};

const commonSuffix = (a: string, b: string): number => {
  let length = 0;
  while (
    length < a.length &&
    length < b.length &&
    a[a.length - 1 - length] === b[b.length - 1 - length]
  ) {
    length += 1;
  }
  return length;
};
