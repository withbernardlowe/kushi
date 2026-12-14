import type { Edit, EditorState } from "./commands.ts";
import type { Replacement } from "./link-rewrite.ts";
import type { Position } from "./selection.ts";

/**
 * Where `position` is once `replacements` are made: after a range on its
 * line, moved by how much the ranges before it grew or shrank; inside a
 * range, at the end of its new text; anywhere else, where it was.
 */
const shifted = (position: Position, replacements: readonly Replacement[]): Position => {
  let moved = 0;
  for (const { line, from, to, text } of replacements) {
    if (line !== position.line || position.column <= from) continue;
    moved +=
      position.column >= to ? text.length - (to - from) : from + text.length - position.column;
  }
  return { line: position.line, column: position.column + moved };
};

/**
 * Makes `replacements` (none overlapping, none spanning lines, in the
 * note's terms) in `state`, the selection moving with the text around it,
 * as an edit made from outside the editor, such as links a move rewrote.
 */
export const replaceRanges = (state: EditorState, replacements: readonly Replacement[]): Edit => {
  const ordered = replacements.toSorted((a, b) => a.line - b.line || a.from - b.from);
  const lines = state.note.lines.map((line, index) => {
    let { text } = line;
    for (const { from, to, text: inserted } of ordered
      .filter((replacement) => replacement.line === index)
      .toReversed()) {
      text = text.slice(0, from) + inserted + text.slice(to);
    }
    return { ...line, text };
  });
  const first = ordered[0]?.line ?? state.selection.focus.line;
  const last = ordered.at(-1)?.line ?? first - 1;
  const touched = last - first + 1;
  const { anchor, focus } = state.selection;
  return {
    state: {
      note: { lines },
      selection: { anchor: shifted(anchor, ordered), focus: shifted(focus, ordered) },
    },
    change: { from: first, removed: touched, inserted: touched },
  };
};
