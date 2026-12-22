import type { EditorState } from "./edit-intents.ts";
import { describeNoteLine, noteContextOf } from "./note-context.ts";
import { lineText, type NoteText } from "./note-text.ts";
import { isCollapsed, type Position } from "./selection.ts";

/** A link name at the caret: what follows `[[` (or `![[`) up to the caret. */
export type LinkQuery = {
  /** Where the name starts, right after `[[`. */
  readonly start: Position;
  /** The name up to the caret. */
  readonly query: string;
};

/** What ends a link's name: its closing `]]`, or `#` or `|` before a heading or alias. */
const NAME_ENDED = /\]\]|[#|]/;

/**
 * Whether a link whose `[[` is at `open` on `line`, with the caret at
 * `caret` after it, is code: in a code block, or with its `[[` or the caret
 * inside a code span.
 */
const inCode = (note: NoteText, line: number, open: number, caret: number): boolean => {
  if (noteContextOf(note).blocks[line]?.block === "code-block") return true;
  // Most lines have no code span, and finding them parses the line.
  if (!lineText(note, line).includes("`")) return false;
  const { spans } = describeNoteLine(note, line);
  const isCode = (column: number) =>
    spans.some(({ from, to, styles }) => from <= column && column < to && styles.includes("code"));
  // Two code spans never touch, so code on both sides of the caret is one span around it.
  return isCode(open) || (isCode(caret - 1) && isCode(caret));
};

/**
 * The link name at the caret: the caret follows `[[` or `![[` on its line
 * with no `]]`, `#` or `|` in between. Undefined anywhere else, in code, and
 * with a selection rather than a caret. It says only where the caret is, not
 * whether the name is being typed or the caret just passes through.
 */
export const linkQueryAt = (state: EditorState): LinkQuery | undefined => {
  if (!isCollapsed(state.selection)) return undefined;
  const { line, column } = state.selection.focus;
  const text = lineText(state.note, line);
  const before = text.slice(0, column);
  const open = before.lastIndexOf("[[");
  if (open === -1) return undefined;
  const query = before.slice(open + 2);
  // Between the two `]` that close the link, its name has ended too.
  if (NAME_ENDED.test(query) || (query.endsWith("]") && text[column] === "]")) return undefined;
  if (inCode(state.note, line, open, column)) return undefined;
  return { start: { line, column: open + 2 }, query };
};

/**
 * The rest of a link already closed after the caret: the rest of its name,
 * then perhaps `#heading` or `|alias`, then `]]`, with no other link between.
 */
const CLOSED_AFTER = /^[^[\]|#]*([|#][^[\]]*)?\]\]/;

/**
 * Where picking a link suggestion writes `text`, and what it writes there:
 * from the start of the name to the caret, closed with `]]`. In a link
 * already closed only the name is replaced, its heading or alias and `]]`
 * kept. Undefined when no link name is at the caret (see `linkQueryAt`).
 */
export const linkCompletion = (
  state: EditorState,
  text: string,
): { readonly from: Position; readonly to: Position; readonly text: string } | undefined => {
  const typed = linkQueryAt(state);
  if (typed === undefined) return undefined;
  const { focus } = state.selection;
  const closed = CLOSED_AFTER.exec(lineText(state.note, focus.line).slice(focus.column));
  return closed === null
    ? { from: typed.start, to: focus, text: `${text}]]` }
    : {
        from: typed.start,
        to: { line: focus.line, column: focus.column + closed[0].length },
        text: `${text}${closed[1] ?? ""}]]`,
      };
};
