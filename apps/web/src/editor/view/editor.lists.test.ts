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

const INK_FAINT = "rgb(170, 168, 165)";
/** `indent` is 1.5em and `marker-gap` 0.5em of the 16px body text. */
const INDENT = 24;
const MARKER_GAP = 8;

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

const BULLET = ".kushi-bullet-mark";

/** The element holding an unordered item's raw marker, which draws the bullet. */
const markOf = (view: EditorView, line: number): HTMLElement =>
  lineAt(view, line).querySelector<HTMLElement>(BULLET) ?? panic(`line ${line} has no bullet`);

/** Where the drawn bullet of the item on `line` is, and its style. */
const bulletOf = (view: EditorView, line: number) => {
  const mark = markOf(view, line);
  const style = getComputedStyle(mark, "::before");
  const rect = mark.getBoundingClientRect();
  const width = parseFloat(style.width);
  const height = parseFloat(style.height);
  const top = rect.top + parseFloat(style.top) + parseFloat(style.marginTop);
  const right = rect.right - parseFloat(style.right);
  return {
    style,
    width,
    height,
    top,
    bottom: top + height,
    right,
    shown: style.display !== "none" && style.content !== "none",
  };
};

/** Whether the raw marker shows, rather than the bullet. */
const showsSource = (view: EditorView, line: number) => ({
  source: getComputedStyle(markOf(view, line)).visibility === "visible",
  bullet: bulletOf(view, line).shown,
});

/** The font size of the text on `line`. */
const bodySize = (view: EditorView, line: number): number =>
  parseFloat(getComputedStyle(lineAt(view, line)).fontSize);

/** The middle of the first visual row of `line`: half a line height below its top. */
const firstLineMiddle = (view: EditorView, line: number): number => {
  const element = lineAt(view, line);
  return element.getBoundingClientRect().top + parseFloat(getComputedStyle(element).lineHeight) / 2;
};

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

  test("an unordered item's marker shows as a faint bullet, its right edge marker-gap left of the text", async () => {
    const view = mount("正文\n- 一\n  * 二\n+ 三\n> - 引用");
    await placeCaret(view, 0, 1);
    for (const [line, textColumn] of [
      [1, 2],
      [2, 4],
      [3, 2],
      [4, 4],
    ] as const) {
      const text = charBox(view, line, textColumn);
      const bullet = bulletOf(view, line);
      expect(showsSource(view, line), `on ${line}`).toEqual({ source: false, bullet: true });
      expect(bullet.right).toBeCloseTo(text.left - MARKER_GAP, 0);
      expect(bullet.width).toBeCloseTo(0.3 * bodySize(view, line), 0);
      expect(bullet.height).toBeCloseTo(bullet.width, 1);
      expect((bullet.top + bullet.bottom) / 2).toBeCloseTo(firstLineMiddle(view, line), 0);
      expect(bullet.style.backgroundColor).toBe(INK_FAINT);
      expect(bullet.style.borderRadius).toBe("50%");
    }
  });

  test("every bullet is 5px across and starts on a whole pixel, whatever lines are above it", () => {
    const view = mount(
      [
        "# 一",
        "- 甲",
        "- `code` 與 **粗體**",
        "",
        "## 二",
        "正文 `code`",
        "- 乙",
        "  - 丙",
        "### 三",
        "- 丁",
        "```",
        "code",
        "```",
        "- 戊",
      ].join("\n"),
    );
    const top = view.element.getBoundingClientRect().top;
    for (const line of [1, 2, 6, 7, 9, 13]) {
      const bullet = bulletOf(view, line);
      expect([bullet.width, bullet.height], `on ${line}`).toEqual([5, 5]);
      const down = bullet.top - top;
      expect(Math.abs(down - Math.round(down)), `on ${line}: ${down}`).toBeLessThan(0.02);
    }
  });

  test("the bullet grows with the text it hangs beside", async () => {
    const view = mount("正文\n- 一");
    await placeCaret(view, 0, 1);
    const small = bulletOf(view, 1).width;
    view.element.style.fontSize = `${2 * bodySize(view, 1)}px`;
    expect(bulletOf(view, 1).width).toBeCloseTo(2 * small, 0);
  });

  test("an ordered item's number, and a quote's >, show as written, faint", async () => {
    const view = mount("正文\n1. 一\n> 引用");
    await placeCaret(view, 0, 1);
    for (const [line, textColumn] of [
      [1, 3],
      [2, 2],
    ] as const) {
      const marker = charBox(view, line, textColumn - 2);
      expect(marker.right).toBeCloseTo(charBox(view, line, textColumn).left - MARKER_GAP, 0);
      const { node } = textAt(view, line, 0);
      const style = getComputedStyle(node.parentElement ?? panic("no parent"));
      expect(style.color).toBe(INK_FAINT);
      expect(style.visibility).toBe("visible");
    }
  });

  test("with the caret at an item's start, or a selection over its marker, the faint marker shows instead of the bullet", async () => {
    const view = mount("- 一\n  * 二\n正文");
    await placeCaret(view, 2, 1);
    const textLeft = charBox(view, 1, 4).left;
    const bulletRight = bulletOf(view, 1).right;
    for (const column of [0, 2, 4]) {
      await placeCaret(view, 1, column);
      expect(showsSource(view, 1), `at ${column}`).toEqual({ source: true, bullet: false });
      expect(charBox(view, 1, 4).left).toBe(textLeft);
    }
    expect(charBox(view, 1, 2).right).toBeCloseTo(bulletRight, 0);
    expect(getComputedStyle(markOf(view, 1)).color).toBe(INK_FAINT);
    await placeCaret(view, 1, 5);
    expect(showsSource(view, 1)).toEqual({ source: false, bullet: true });
    view.select({ anchor: { line: 0, column: 3 }, focus: { line: 1, column: 5 } });
    await view.settled();
    expect(showsSource(view, 1)).toEqual({ source: true, bullet: false });
    expect(showsSource(view, 0)).toEqual({ source: false, bullet: true });
  });

  test("arrow keys step through the marker one column at a time, and Home goes to the line start", async () => {
    const view = mount("正文\n  - 項目");
    await placeCaret(view, 0, 2);
    await userEvent.keyboard("{ArrowRight}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 0));
    expect(snapshotOf(view).lines[1]?.showsSource).toBe(true);
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 3));
    await placeCaret(view, 1, 6);
    await userEvent.keyboard("{Home}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 4));
    await userEvent.keyboard("{ArrowLeft}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 3));
    await userEvent.keyboard("{Home}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 0));
  });

  test("a task shows its box, not a bullet", async () => {
    const view = mount("正文\n- [ ] 任務");
    await placeCaret(view, 0, 1);
    expect(lineAt(view, 1).querySelector(BULLET)).toBeNull();
    expect(lineAt(view, 1).querySelector(".kushi-task-mark")).not.toBeNull();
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
    expect(getComputedStyle(node.parentElement ?? panic("no parent")).fontWeight).toBe("700");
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
