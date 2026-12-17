import { type BlockLine, scanBlocks } from "./blocks.ts";
import { describeLine, type LineDescription, listIndentUnit } from "./line-description.ts";
import { lineText, type NoteText } from "./note-text.ts";

/**
 * What describing one line needs from the rest of its note: which block each
 * line is in, and the note's list indent unit. Both are read from the whole
 * note, so an edit to one line can change how another is drawn: a ``` that
 * closes a block redraws the lines it encloses, and a line that changes the
 * indent unit (one indented by two spaces in a note indented by fours)
 * changes every indented list line's level. The unit is a deliberate
 * exception to describing a list line by its own indent alone: it lets notes
 * indented by two and by four spaces both nest one level per step.
 */
export type NoteContext = {
  readonly indentUnit: number;
  readonly blocks: readonly (BlockLine | undefined)[];
};

/** Notes are immutable, so each one's context is worked out once and kept while it lives. */
const contexts = new WeakMap<NoteText, NoteContext>();

/** The context of `note`'s lines, worked out once per note. */
export const noteContextOf = (note: NoteText): NoteContext => {
  const cached = contexts.get(note);
  if (cached !== undefined) return cached;
  const blocks = scanBlocks(note);
  const context = {
    indentUnit: listIndentUnit(
      note.lines.map((line) => line.text),
      blocks,
    ),
    blocks,
  };
  contexts.set(note, context);
  return context;
};

/** How to draw line `index` of `note`, in the context of the rest of the note. */
export const describeNoteLine = (note: NoteText, index: number): LineDescription => {
  const { indentUnit, blocks } = noteContextOf(note);
  return describeLine(lineText(note, index), indentUnit, blocks[index]);
};
