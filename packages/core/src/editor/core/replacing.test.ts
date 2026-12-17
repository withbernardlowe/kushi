import { describe, expect, test } from "vitest";
import { caret, createState, replaceRanges, serializeNoteText } from "./index.ts";

describe("replaceRanges", () => {
  test("replaces each range and changes only the lines they are on", () => {
    const state = createState("見 [[想法]]\n中間\n[[想法]] 與 [[想法]]\n");
    const edit = replaceRanges(state, [
      { line: 0, from: 4, to: 6, text: "新的靈感" },
      { line: 2, from: 2, to: 4, text: "甲" },
      { line: 2, from: 11, to: 13, text: "乙丙" },
    ]);
    expect(serializeNoteText(edit.state.note)).toBe("見 [[新的靈感]]\n中間\n[[甲]] 與 [[乙丙]]\n");
    expect(edit.change).toEqual({ from: 0, removed: 3, inserted: 3 });
  });

  test("moves a caret after a range on its line by how much the range grew", () => {
    const state = createState("見 [[想法]]。\n", caret(0, 9));
    const edit = replaceRanges(state, [{ line: 0, from: 4, to: 6, text: "新的靈感" }]);
    expect(edit.state.selection).toEqual(caret(0, 11));
  });

  test("leaves a caret before a range, or on another line, where it is", () => {
    const text = "見 [[想法]]\n[[想法]]\n";
    const replacements = [{ line: 0, from: 4, to: 6, text: "新的靈感" }];
    expect(replaceRanges(createState(text, caret(0, 4)), replacements).state.selection).toEqual(
      caret(0, 4),
    );
    expect(replaceRanges(createState(text, caret(1, 6)), replacements).state.selection).toEqual(
      caret(1, 6),
    );
  });

  test("puts a caret inside a range at the end of its new text", () => {
    const state = createState("[[想法]]\n", caret(0, 3));
    const edit = replaceRanges(state, [{ line: 0, from: 2, to: 4, text: "新的靈感" }]);
    expect(edit.state.selection).toEqual(caret(0, 6));
  });

  test("moves both ends of a selection", () => {
    const state = createState("[[想法]] 和 [[想法]]\n", {
      anchor: { line: 0, column: 0 },
      focus: { line: 0, column: 9 },
    });
    const edit = replaceRanges(state, [
      { line: 0, from: 2, to: 4, text: "新的靈感" },
      { line: 0, from: 11, to: 13, text: "新的靈感" },
    ]);
    expect(edit.state.selection).toEqual({
      anchor: { line: 0, column: 0 },
      focus: { line: 0, column: 11 },
    });
  });
});
