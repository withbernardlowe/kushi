import type { TextRange } from "./inline.ts";

/**
 * A place between two characters: a line index and a column, counted in
 * UTF-16 code units into that line's text (the same unit the DOM uses).
 */
export type Position = { readonly line: number; readonly column: number };

/**
 * The selection range. `anchor` is where it started, `focus` where the caret
 * is; they are equal when the selection is just a caret.
 */
export type Selection = { readonly anchor: Position; readonly focus: Position };

export const caret = (line: number, column: number): Selection => {
  const position = { line, column };
  return { anchor: position, focus: position };
};

export const comparePositions = (a: Position, b: Position): number =>
  a.line !== b.line ? a.line - b.line : a.column - b.column;

export const isCollapsed = (selection: Selection): boolean =>
  comparePositions(selection.anchor, selection.focus) === 0;

/**
 * Whether `selection` touches the range `[from, to]` of line `line`, both
 * ends included: the caret is in it or right at its edges, or the
 * selection overlaps or covers it.
 */
export const selectionTouches = (selection: Selection, line: number, range: TextRange): boolean => {
  const { start, end } = orderedRange(selection);
  return (
    comparePositions(start, { line, column: range.to }) <= 0 &&
    comparePositions(end, { line, column: range.from }) >= 0
  );
};

/** The selection's ends in document order. */
export const orderedRange = (selection: Selection): { start: Position; end: Position } =>
  comparePositions(selection.anchor, selection.focus) <= 0
    ? { start: selection.anchor, end: selection.focus }
    : { start: selection.focus, end: selection.anchor };
