import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  applyEditIntent,
  type EditIntent,
  createState,
  type Edit,
  editKindOf,
  type EditorState,
  emptyHistory,
  type History,
  type Position,
  recordEdit,
  redo,
  serializeNoteText,
  setSelection,
  undo,
} from "./index.ts";

const text = fc
  .array(
    fc.oneof(
      fc.string({ unit: "grapheme", maxLength: 4 }),
      fc.constantFrom("- ", "1. ", "- [ ] ", "> ", "\t"),
      fc.constantFrom("\n", "\r\n", "  ", "👩‍👩‍👧", "中文", "🇹🇼"),
    ),
    { maxLength: 8 },
  )
  .map((pieces) => pieces.join(""));

// Typing and deleting weigh more, so runs of them often merge into one step.
const intent: fc.Arbitrary<EditIntent> = fc.oneof(
  { arbitrary: fc.record({ _tag: fc.constant("InsertText" as const), text }), weight: 6 },
  {
    arbitrary: fc.constantFrom<EditIntent>({ _tag: "DeleteBackward" }, { _tag: "DeleteForward" }),
    weight: 3,
  },
  fc.record({ _tag: fc.constant("Paste" as const), text }),
  fc.record({ _tag: fc.constant("ToggleTask" as const), line: fc.nat({ max: 20 }) }),
  fc.constantFrom<EditIntent>(
    { _tag: "InsertLineBreak" },
    { _tag: "InsertBreakInItem" },
    { _tag: "IndentItem" },
    { _tag: "OutdentItem" },
    { _tag: "DeleteBackward" },
    { _tag: "DeleteForward" },
    { _tag: "DeleteSelection" },
  ),
);

/**
 * One thing the writer does: maybe move the selection first (to points
 * picked by fractions of the note, so they always fall inside it), then
 * run an intent, some milliseconds after the last.
 */
type Action = {
  readonly move: readonly [number, number] | null;
  readonly intent: EditIntent;
  readonly gap: number;
};

const share = fc.double({ min: 0, max: 1, noNaN: true });

const action: fc.Arbitrary<Action> = fc.record({
  // Half the time the selection stays where the last edit left it.
  move: fc.option(fc.tuple(share, share), { freq: 1 }),
  intent,
  gap: fc.nat({ max: 1500 }),
});

/** The position a fraction of the way through the note, by line and then by column. */
const positionAt = (state: EditorState, fraction: number): Position => {
  const lines = state.note.lines;
  const line = Math.min(lines.length - 1, Math.floor(fraction * lines.length));
  const length = lines[line]?.text.length ?? 0;
  return { line, column: Math.round(((fraction * lines.length) % 1) * length) };
};

/**
 * Runs `actions` from `start`, recording each edit. `edited` is the state
 * right after the last edit that changed the text, where redo ends up, or
 * the end state when no edit did.
 */
const runAll = (start: EditorState, actions: readonly Action[]) => {
  let state = start;
  let edited: EditorState | undefined;
  let history = emptyHistory;
  let at = 0;
  for (const { move, intent: next, gap } of actions) {
    if (move !== null) {
      state = setSelection(state, {
        anchor: positionAt(state, move[0]),
        focus: positionAt(state, move[1]),
      });
    }
    const target =
      next._tag === "ToggleTask" ? { ...next, line: next.line % state.note.lines.length } : next;
    const edit = applyEditIntent(state, target);
    at += gap;
    const recorded = recordEdit(history, state, edit, editKindOf(target), at);
    if (recorded !== history) edited = edit.state;
    history = recorded;
    state = edit.state;
  }
  return { state, edited: edited ?? state, history };
};

/** `edit` changed only the lines its change names, going from `from`. */
const expectOnlyChangedLines = (from: EditorState, edit: Edit) => {
  const old = from.note.lines;
  const now = edit.state.note.lines;
  const { from: first, removed, inserted } = edit.change;
  expect(old.length - removed + inserted).toBe(now.length);
  expect(now.slice(0, first)).toEqual(old.slice(0, first));
  expect(now.slice(first + inserted)).toEqual(old.slice(first + removed));
};

/** Undoes every step, checking each one changes only the lines it names. */
const undoEverything = (state: EditorState, history: History) => {
  let current = { state, history };
  for (let undone = undo(history); undone !== undefined; undone = undo(undone.history)) {
    expectOnlyChangedLines(current.state, undone.edit);
    current = { state: undone.edit.state, history: undone.history };
  }
  return current;
};

const scenario = fc.tuple(text, fc.array(action, { maxLength: 25 }));

describe("any run of edits", () => {
  test("undone all the way gives back the original text, byte for byte", () => {
    fc.assert(
      fc.property(scenario, ([raw, actions]) => {
        const { state, history } = runAll(createState(raw), actions);
        const undone = undoEverything(state, history);
        expect(serializeNoteText(undone.state.note)).toBe(raw);
      }),
    );
  });

  test("undone all the way and redone all the way gives back the same state", () => {
    fc.assert(
      fc.property(scenario, ([raw, actions]) => {
        const done = runAll(createState(raw), actions);
        let current = undoEverything(done.state, done.history);
        for (let redone = redo(current.history); redone !== undefined;) {
          expectOnlyChangedLines(current.state, redone.edit);
          current = { state: redone.edit.state, history: redone.history };
          redone = redo(current.history);
        }
        expect(serializeNoteText(current.state.note)).toBe(serializeNoteText(done.state.note));
        expect(current.state.selection).toEqual(done.edited.selection);
      }),
    );
  });

  test("undo then redo gives back the same state", () => {
    fc.assert(
      fc.property(scenario, ([raw, actions]) => {
        const done = runAll(createState(raw), actions);
        const undone = undo(done.history);
        if (undone === undefined) return;
        const redone = redo(undone.history);
        expect(redone?.edit.state.note).toEqual(done.state.note);
        expect(redone?.edit.state.selection).toEqual(done.edited.selection);
      }),
    );
  });
});
