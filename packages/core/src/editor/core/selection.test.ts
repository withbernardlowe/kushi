import { describe, expect, test } from "vitest";
import { caret, selectionTouches } from "./selection.ts";

describe("whether a selection touches a range of a line", () => {
  const link = { from: 2, to: 6 };

  test("a caret touches it anywhere from its start to its end, both included", () => {
    for (const column of [2, 4, 6]) expect(selectionTouches(caret(1, column), 1, link)).toBe(true);
    for (const column of [0, 1, 7]) expect(selectionTouches(caret(1, column), 1, link)).toBe(false);
    expect(selectionTouches(caret(0, 4), 1, link)).toBe(false);
  });

  test("a selection touches it when either end is in it or it covers it, in either direction", () => {
    const select = (anchor: [number, number], focus: [number, number]) => ({
      anchor: { line: anchor[0], column: anchor[1] },
      focus: { line: focus[0], column: focus[1] },
    });
    expect(selectionTouches(select([1, 0], [1, 3]), 1, link)).toBe(true);
    expect(selectionTouches(select([1, 5], [1, 9]), 1, link)).toBe(true);
    expect(selectionTouches(select([2, 0], [0, 0]), 1, link)).toBe(true);
    expect(selectionTouches(select([1, 0], [1, 1]), 1, link)).toBe(false);
    expect(selectionTouches(select([1, 7], [2, 0]), 1, link)).toBe(false);
  });
});
