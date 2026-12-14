import { lineText } from "./note-text.ts";
import type { EditorState } from "./edit-intents.ts";
import { isCollapsed, type Position } from "./selection.ts";

/** A link name being typed: what follows `[[` (or `![[`) up to the caret. */
export type LinkQuery = {
  /** Where the name starts, right after `[[`. */
  readonly start: Position;
  /** The name typed so far. */
  readonly query: string;
};

/** What ends a link's name: its closing `]]`, or `#` or `|` before a heading or alias. */
const NAME_ENDED = /\]\]|[#|]/;

/**
 * The link name being typed at the caret: the caret follows `[[` or `![[`
 * on its line with no `]]`, `#` or `|` in between. Undefined anywhere else,
 * and with a selection rather than a caret.
 */
export const linkQueryAt = (state: EditorState): LinkQuery | undefined => {
  if (!isCollapsed(state.selection)) return undefined;
  const { line, column } = state.selection.focus;
  const before = lineText(state.note, line).slice(0, column);
  const open = before.lastIndexOf("[[");
  if (open === -1) return undefined;
  const query = before.slice(open + 2);
  return NAME_ENDED.test(query) ? undefined : { start: { line, column: open + 2 }, query };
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
 * kept. Undefined when no link name is being typed at the caret.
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
