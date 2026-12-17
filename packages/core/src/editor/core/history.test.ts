import { describe, expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import {
  applyEditIntent,
  caret,
  type EditIntent,
  createState,
  editKindOf,
  type EditorState,
  emptyHistory,
  type History,
  recordEdit,
  redo,
  serializeNoteText,
  undo,
} from "./index.ts";

/** Applies `intent` to `state` and records it at time `at`. */
const step = (history: History, state: EditorState, intent: EditIntent, at: number) => {
  const edit = applyEditIntent(state, intent);
  return {
    history: recordEdit(history, state, edit, editKindOf(intent), at),
    state: edit.state,
  };
};

const type = (text: string): EditIntent => ({ _tag: "InsertText", text });

describe("undo", () => {
  test("puts back the text and selection from before the edit", () => {
    const start = createState("ab", caret(0, 1));
    const typed = step(emptyHistory, start, type("x"), 0);
    const undone = undo(typed.history);
    expect(undone?.edit.state).toEqual(start);
    expect(undone?.edit.change).toEqual({ from: 0, removed: 1, inserted: 1 });
  });

  test("does nothing with nothing to undo", () => {
    expect(undo(emptyHistory)).toBeUndefined();
  });
});

/** Runs `intents` from `state`, one every `gap` ms, each from where the last left the selection. */
const run = (state: EditorState, intents: readonly EditIntent[], gap = 100) =>
  intents.reduce((done, intent, index) => step(done.history, done.state, intent, index * gap), {
    history: emptyHistory,
    state,
  });

/** Undoes everything, returning the text after each undo. */
const undoAll = (history: History): string[] => {
  const texts: string[] = [];
  for (let undone = undo(history); undone !== undefined; undone = undo(undone.history)) {
    texts.push(serializeNoteText(undone.edit.state.note));
  }
  return texts;
};

describe("undo steps", () => {
  test("a run of typing is one step", () => {
    const { history } = run(createState(""), [type("a"), type("b"), type("c")]);
    expect(undoAll(history)).toEqual([""]);
  });

  test("a run of Backspace is one step, and a run of Delete another", () => {
    const backspace: EditIntent = { _tag: "DeleteBackward" };
    const del: EditIntent = { _tag: "DeleteForward" };
    const { history } = run(createState("abcdef", caret(0, 3)), [backspace, backspace, del, del]);
    expect(undoAll(history)).toEqual(["adef", "abcdef"]);
  });

  test("changing kind starts a new step", () => {
    const { history } = run(createState(""), [type("a"), type("b"), { _tag: "DeleteBackward" }]);
    expect(undoAll(history)).toEqual(["ab", ""]);
  });

  test("a pause over a second starts a new step", () => {
    const { history } = run(createState(""), [type("a"), type("b")], 1001);
    expect(undoAll(history)).toEqual(["a", ""]);
  });

  test("typing after the caret moved starts a new step", () => {
    const first = step(emptyHistory, createState("xy"), type("a"), 0);
    const moved = { ...first.state, selection: caret(0, 3) };
    const second = step(first.history, moved, type("b"), 10);
    expect(serializeNoteText(second.state.note)).toBe("axyb");
    expect(undoAll(second.history)).toEqual(["axy", "xy"]);
  });

  test.each<[string, EditIntent]>([
    ["Enter", { _tag: "InsertLineBreak" }],
    ["paste", { _tag: "Paste", text: "p" }],
    ["cut", { _tag: "DeleteSelection" }],
  ])("%s is a step of its own, every time", (_, intent) => {
    const { history } = run(createState("- [ ] abc", caret(0, 9)), [intent, intent, type("a")]);
    expect(undoAll(history)).toHaveLength(intent._tag === "DeleteSelection" ? 1 : 3);
  });

  test("toggling a task and indenting are each a step of their own", () => {
    const { history } = run(createState("- a\n- [ ] b", caret(1, 7)), [
      { _tag: "ToggleTask", line: 1 },
      { _tag: "ToggleTask", line: 1 },
      { _tag: "IndentItem" },
      { _tag: "IndentItem" },
    ]);
    expect(undoAll(history)).toEqual([
      "- a\n  - [ ] b",
      "- a\n- [ ] b",
      "- a\n- [x] b",
      "- a\n- [ ] b",
    ]);
  });

  test("an edit that changes no text is not a step", () => {
    const { history } = run(createState("a"), [{ _tag: "DeleteBackward" }]);
    expect(undo(history)).toBeUndefined();
  });

  test("keeps the newest 500 steps", () => {
    const intents = Array.from({ length: 501 }, (): EditIntent => ({ _tag: "InsertLineBreak" }));
    const { history } = run(createState(""), intents);
    const texts = undoAll(history);
    expect(texts).toHaveLength(500);
    expect(texts.at(-1)).toBe("\n");
  });
});

describe("redo", () => {
  test("makes the undone step again, selection included", () => {
    const typed = run(createState("ab", caret(0, 1)), [type("x"), type("y")]);
    const undone = undo(typed.history);
    const redone = undone && redo(undone.history);
    expect(redone?.edit.state).toEqual(typed.state);
    expect(redone?.edit.change).toEqual({ from: 0, removed: 1, inserted: 1 });
  });

  test("has nothing left once a new edit is made", () => {
    const typed = run(createState(""), [type("a")]);
    const undone = undo(typed.history) ?? panic("nothing undone");
    const again = step(undone.history, undone.edit.state, type("b"), 50);
    expect(redo(again.history)).toBeUndefined();
  });

  test("an edit right after an undo starts a new step", () => {
    const typed = run(createState(""), [type("a"), type("b")]);
    const undone = undo(typed.history) ?? panic("nothing undone");
    const redone = redo(undone.history) ?? panic("nothing redone");
    const again = step(redone.history, redone.edit.state, type("c"), 250);
    expect(undoAll(again.history)).toEqual(["ab", ""]);
  });
});
