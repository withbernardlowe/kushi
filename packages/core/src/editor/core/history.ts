import { unreachable } from "../../lib/result/index.ts";
import type { EditIntent, Edit, EditorState, LineChange } from "./edit-intents.ts";
import { comparePositions } from "./selection.ts";

/**
 * How an edit joins undo steps. A run of typing, of Backspace or of Delete
 * makes one step; an edit that stands alone (Enter, paste, cut, indent,
 * toggling a task) is always a step of its own.
 */
export type EditKind = "typing" | "deleteBackward" | "deleteForward" | "alone";

/**
 * One undo step: the state before its first edit and after its last, and
 * which lines changed between the two (in the `before` note's terms).
 */
type UndoStep = {
  readonly before: EditorState;
  readonly after: EditorState;
  readonly change: LineChange;
  readonly kind: EditKind;
  /** When the step's last edit was made, in milliseconds. */
  readonly at: number;
};

/**
 * The undo and redo stacks, newest step last. `newestStepGrows` is whether
 * the newest undo step may still take in the next edit: not after an undo
 * or redo, nor after an edit that stands alone.
 */
export type History = {
  readonly undo: readonly UndoStep[];
  readonly redo: readonly UndoStep[];
  readonly newestStepGrows: boolean;
};

export const emptyHistory: History = { undo: [], redo: [], newestStepGrows: false };

/** The most undo steps kept; past this the oldest is dropped. */
export const UNDO_STEP_LIMIT = 500;

/** A pause longer than this, in milliseconds, starts a new undo step. */
export const STEP_PAUSE_MS = 1000;

export const editKindOf = (intent: EditIntent): EditKind => {
  switch (intent._tag) {
    case "InsertText":
      return "typing";
    case "DeleteBackward":
      return "deleteBackward";
    case "DeleteForward":
      return "deleteForward";
    case "Paste":
    case "InsertLineBreak":
    case "InsertBreakInItem":
    case "IndentItem":
    case "OutdentItem":
    case "ToggleTask":
    case "DeleteSelection":
    case "CompleteLink":
      return "alone";
    default:
      return unreachable(intent);
  }
};

/**
 * The history once `edit`, made from `before` at time `at`, is recorded. An
 * edit that changes no text is not recorded. It joins the newest undo step
 * when both are the same kind of typing or deleting, it starts where that
 * step left the selection, and it comes within `STEP_PAUSE_MS` of it.
 * Recording empties the redo stack.
 */
export const recordEdit = (
  history: History,
  before: EditorState,
  edit: Edit,
  kind: EditKind,
  at: number,
): History => {
  if (!changesText(before, edit)) return history;
  const last = history.undo.at(-1);
  if (
    last !== undefined &&
    history.newestStepGrows &&
    last.kind === kind &&
    at - last.at <= STEP_PAUSE_MS &&
    sameSelection(last.after, before)
  ) {
    const merged: UndoStep = {
      before: last.before,
      after: edit.state,
      change: composeChanges(last, edit),
      kind,
      at,
    };
    return { undo: history.undo.with(-1, merged), redo: [], newestStepGrows: true };
  }
  const added: UndoStep = { before, after: edit.state, change: edit.change, kind, at };
  return {
    undo: [...history.undo, added].slice(-UNDO_STEP_LIMIT),
    redo: [],
    newestStepGrows: kind !== "alone",
  };
};

/**
 * Takes back the newest undo step: the state from before it, and which
 * lines that changes from the current note. Undefined when there is none.
 */
export const undo = (history: History): { history: History; edit: Edit } | undefined => {
  const last = history.undo.at(-1);
  if (last === undefined) return undefined;
  const { from, removed, inserted } = last.change;
  return {
    history: {
      undo: history.undo.slice(0, -1),
      redo: [...history.redo, last],
      newestStepGrows: false,
    },
    edit: { state: last.before, change: { from, removed: inserted, inserted: removed } },
  };
};

/** Makes the step undone last again. Undefined when there is none. */
export const redo = (history: History): { history: History; edit: Edit } | undefined => {
  const last = history.redo.at(-1);
  if (last === undefined) return undefined;
  return {
    history: {
      undo: [...history.undo, last],
      redo: history.redo.slice(0, -1),
      newestStepGrows: false,
    },
    edit: { state: last.after, change: last.change },
  };
};

/** Whether `edit` changed any line, its text or its ending. */
export const changesText = (before: EditorState, { state, change }: Edit): boolean => {
  if (change.removed !== change.inserted) return true;
  for (let index = change.from; index < change.from + change.removed; index++) {
    const old = before.note.lines[index];
    const now = state.note.lines[index];
    if (old?.text !== now?.text || old?.ending !== now?.ending) return true;
  }
  return false;
};

const sameSelection = (a: EditorState, b: EditorState): boolean =>
  comparePositions(a.selection.anchor, b.selection.anchor) === 0 &&
  comparePositions(a.selection.focus, b.selection.focus) === 0;

/**
 * The lines changed from `step.before` to `edit.state`, given the lines
 * each changed: everything but the lines both kept at the start and at the end.
 */
const composeChanges = (step: UndoStep, edit: Edit): LineChange => {
  const first = step.change;
  const second = edit.change;
  const originalLines = step.before.note.lines.length;
  const middleLines = step.after.note.lines.length;
  const finalLines = edit.state.note.lines.length;
  const keptBefore = Math.min(first.from, second.from);
  const keptAfter = Math.min(
    originalLines - first.from - first.removed,
    middleLines - second.from - second.removed,
  );
  return {
    from: keptBefore,
    removed: originalLines - keptBefore - keptAfter,
    inserted: finalLines - keptBefore - keptAfter,
  };
};
