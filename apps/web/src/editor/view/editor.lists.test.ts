import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./index.ts";
import {
  lineAt,
  measureLayout,
  mountForTest as mount,
  ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  placeCaret,
  unmountAll,
  whileRunning,
} from "./testing.ts";
import { snapshotOf } from "./snapshot.ts";

afterEach(unmountAll);

const INK_FAINT = "rgb(179, 176, 170)";
/** `indent` is 1.5em and `marker-gap` 0.5em of the 17px body text. */
const INDENT = 25.5;
const MARKER_GAP = 8.5;

/** The text node and offset of `column` in `line`. */
const textAt = (view: EditorView, line: number, column: number): { node: Text; offset: number } => {
  const walker = document.createTreeWalker(lineAt(view, line), NodeFilter.SHOW_TEXT);
  let remaining = column;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text && remaining < node.length) return { node, offset: remaining };
    remaining -= node.textContent?.length ?? 0;
  }
  return panic(`no character at ${line}:${column}`);
};

/** Where the character at `line`, `column` is drawn (its first box, if it wraps). */
const charBox = (view: EditorView, line: number, column: number): DOMRect => {
  const { node, offset } = textAt(view, line, column);
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, offset + 1);
  return range.getClientRects()[0] ?? panic(`nothing drawn at ${line}:${column}`);
};

/** Where the characters `[from, to)` of `line` end on screen. */
const rangeRight = (view: EditorView, line: number, from: number, to: number): number => {
  const start = textAt(view, line, from);
  const end = textAt(view, line, to - 1);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return range.getBoundingClientRect().right;
};

/** The left edge of body text: where the text of a line with no indent starts. */
const marginOf = (view: EditorView): number => view.element.getBoundingClientRect().left;

describe("lists", () => {
  test("each level's text is indented one indent more, the first level too", () => {
    const view = mount("正文\n- 一\n  - 二\n    - 三");
    const margin = marginOf(view);
    expect(charBox(view, 0, 0).left).toBeCloseTo(margin, 0);
    expect(charBox(view, 1, 2).left).toBeCloseTo(margin + INDENT, 0);
    expect(charBox(view, 2, 4).left).toBeCloseTo(margin + 2 * INDENT, 0);
    expect(charBox(view, 3, 6).left).toBeCloseTo(margin + 3 * INDENT, 0);
    expect(snapshotOf(view).lines[2]?.text).toBe("  - 二");
  });

  test("the marker shows as written, faint, its right edge marker-gap left of the text", () => {
    const view = mount("- 一\n  * 二\n+ 三");
    for (const [line, column] of [
      [0, 0],
      [1, 2],
      [2, 0],
    ] as const) {
      const marker = charBox(view, line, column);
      const text = charBox(view, line, column + 2);
      expect(marker.right).toBeCloseTo(text.left - MARKER_GAP, 0);
      const { node } = textAt(view, line, column);
      expect(getComputedStyle(node.parentElement ?? panic("no parent")).color).toBe(INK_FAINT);
    }
  });

  test("two spaces, four spaces and a tab each nest one level", async () => {
    for (const note of ["- 一\n  - 二", "- 一\n    - 二", "- 一\n\t- 二"]) {
      const view = mount(note);
      const textColumn = note.split("\n")[1]?.indexOf("二") ?? panic("no second item");
      const left = charBox(view, 1, textColumn).left;
      expect(left, `in ${JSON.stringify(note)}`).toBeCloseTo(marginOf(view) + 2 * INDENT, 0);
      await unmountAll();
    }
  });

  test("ordered markers use tabular numbers, so 9. and 10. end at the same place", () => {
    const view = mount("9. 九\n10. 十\n11) 十一");
    expect(
      getComputedStyle(textAt(view, 1, 0).node.parentElement ?? panic("")).fontVariantNumeric,
    ).toBe("tabular-nums");
    const nineEnd = rangeRight(view, 0, 0, 2);
    expect(rangeRight(view, 1, 0, 3)).toBeCloseTo(nineEnd, 0);
    expect(rangeRight(view, 2, 0, 3)).toBeCloseTo(nineEnd, 0);
    expect(charBox(view, 1, 4).left).toBeCloseTo(charBox(view, 0, 3).left, 0);
  });

  test("a long item wraps under its own text, not under the marker", () => {
    const long = "很長的項目".repeat(30);
    const view = mount(`- ${long}`);
    const first = charBox(view, 0, 2);
    const last = charBox(view, 0, long.length + 1);
    expect(last.top).toBeGreaterThan(first.top);
    const range = document.createRange();
    range.selectNodeContents(textAt(view, 0, 2).node);
    const lefts = Array.from(range.getClientRects(), (rect) => Math.round(rect.left));
    expect(new Set(lefts)).toEqual(new Set([Math.round(first.left)]));
  });

  test("an indented line without a marker lines up with the text of the item above", () => {
    const view = mount("- 一\n  一的延續\n  - 二\n    二的延續\n1. 第一\n   第一的延續");
    expect(charBox(view, 1, 2).left).toBeCloseTo(charBox(view, 0, 2).left, 0);
    expect(charBox(view, 3, 4).left).toBeCloseTo(charBox(view, 2, 4).left, 0);
    expect(charBox(view, 5, 3).left).toBeCloseTo(charBox(view, 4, 3).left, 0);
  });

  test("inline styles show inside an item", () => {
    const view = mount("- 有**粗體**的項目");
    const { node } = textAt(view, 0, 5);
    expect(getComputedStyle(node.parentElement ?? panic("no parent")).fontWeight).toBe("600");
  });

  test("when a note's indent changes from four spaces to two, its items move to their new levels", async () => {
    const view = mount("- 一\n    - 二\n正文");
    expect(charBox(view, 1, 6).left).toBeCloseTo(marginOf(view) + 2 * INDENT, 0);
    await placeCaret(view, 2, 2);
    await userEvent.keyboard("{Enter}  - 2");
    await view.settled();
    expect(view.text()).toBe("- 一\n    - 二\n正文\n  - 2");
    expect(charBox(view, 3, 4).left).toBeCloseTo(marginOf(view) + 2 * INDENT, 0);
    expect(charBox(view, 1, 6).left).toBeCloseTo(marginOf(view) + 3 * INDENT, 0);
  });

  test("typing - and a space starts an item; typing after it goes into the item's text", async () => {
    const view = mount("");
    await userEvent.keyboard("- ");
    await view.settled();
    expect(snapshotOf(view).lines[0]?.kind.kind).toBe("list-item");
    await userEvent.keyboard("項目");
    await view.settled();
    expect(view.text()).toBe("- 項目");
    expect(view.state().selection).toEqual(caret(0, 4));
    expect(charBox(view, 0, 2).left).toBeCloseTo(marginOf(view) + INDENT, 0);
  });
});

describe("editing a list", () => {
  test("Enter continues the list, and Enter on the empty item leaves it", async () => {
    const view = mount("- 一");
    await placeCaret(view, 0, 3);
    await userEvent.keyboard("{Enter}二{Enter}{Enter}正文");
    await view.settled();
    expect(view.text()).toBe("- 一\n- 二\n正文");
    expect(snapshotOf(view).lines[1]?.kind.kind).toBe("list-item");
    expect(snapshotOf(view).lines[2]?.kind.kind).toBe("body");
  });

  test("Shift+Enter breaks the line inside the item, its text lined up with the item's", async () => {
    const view = mount("- 一");
    await placeCaret(view, 0, 3);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}續");
    await view.settled();
    expect(view.text()).toBe("- 一\n  續");
    expect(charBox(view, 1, 2).left).toBeCloseTo(charBox(view, 0, 2).left, 0);
  });

  test("Tab and Shift+Tab move an item a level in and out, the caret staying in its text", async () => {
    const view = mount("- 一\n- 二");
    await placeCaret(view, 1, 3);
    await userEvent.keyboard("{Tab}");
    await view.settled();
    expect(view.text()).toBe("- 一\n  - 二");
    expect(view.state().selection).toEqual(caret(1, 5));
    expect(charBox(view, 1, 4).left).toBeCloseTo(marginOf(view) + 2 * INDENT, 0);
    expect(document.activeElement).toBe(view.element);
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await view.settled();
    expect(view.text()).toBe("- 一\n- 二");
    expect(view.state().selection).toEqual(caret(1, 3));
  });

  test("in a code block, Enter is a plain newline, even after a line that looks like an item", async () => {
    const view = mount("```\n- 不是清單\n```");
    await placeCaret(view, 1, 6);
    await userEvent.keyboard("{Enter}x");
    await view.settled();
    expect(view.text()).toBe("```\n- 不是清單\nx\n```");
  });

  test("outside a list, Tab moves the focus on as usual and changes nothing", async () => {
    const view = mount("正文");
    const after = document.createElement("button");
    document.body.append(after);
    await placeCaret(view, 0, 1);
    await userEvent.keyboard("{Tab}");
    await view.settled();
    expect(view.text()).toBe("正文");
    expect(document.activeElement).toBe(after);
  });
});

describe("the layout does not jump", () => {
  const NOTE = [
    "清單之前的正文。",
    "- 第一項，寫得長一點讓它可以自動換行，看看游標經過的時候版面會不會動。English words too.",
    "  - 第二層的 **粗體** 項目",
    "    第二層的延續",
    "\t- 用 Tab 縮排",
    "9. 第九項",
    "10. 第十項",
    "- ",
    "清單之後的正文。",
  ].join("\n");

  // 19 presses, each checked before the next, so one call to the browser
  // each (see ONE_CALL_AT_A_TIME_TIMEOUT_MS).
  test(
    "moving the caret through list items and their markers moves nothing",
    async ({ signal }) => {
      const view = mount(NOTE);
      await placeCaret(view, 0, 3);
      const before = measureLayout(view.element);
      const keys = [
        "{ArrowDown}",
        "{Home}",
        "{ArrowRight}",
        "{ArrowRight}",
        "{End}",
        ...Array<string>(8).fill("{ArrowDown}"),
        "{Home}",
        "{ArrowLeft}",
        "{ArrowUp}",
        "{Home}",
        "{ArrowLeft}",
        "{ArrowUp}",
      ];
      for (const key of whileRunning(signal, keys)) {
        await userEvent.keyboard(key);
        await view.settled();
        expect(measureLayout(view.element), `after ${key}`).toEqual(before);
      }
      for (let line = 0; line < 9; line++) {
        for (const column of whileRunning(signal, [0, 1, 2, 3, 4, 5])) {
          if (column > (view.state().note.lines[line]?.text.length ?? 0)) continue;
          await placeCaret(view, line, column);
          expect(measureLayout(view.element), `at ${line}:${column}`).toEqual(before);
        }
      }
    },
    ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  );
});
