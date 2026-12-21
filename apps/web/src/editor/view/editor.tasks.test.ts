import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./index.ts";
import { lineAt, measureLayout, mountForTest as mount, placeCaret, unmountAll } from "./testing.ts";
import { snapshotOf } from "./snapshot.ts";

afterEach(unmountAll);

const INK_FAINT = "rgb(170, 168, 165)";
const INK_META = "rgb(146, 144, 141)";
/** `indent` is 1.5em and `marker-gap` 0.5em of the 16px body text. */
const INDENT = 24;
const MARKER_GAP = 8;

/** The element holding a task's raw marker and box, which draws the box. */
const markOf = (view: EditorView, line: number): HTMLElement =>
  lineAt(view, line).querySelector<HTMLElement>(".kushi-task-mark") ??
  panic(`line ${line} has no task mark`);

/** Where the drawn box of the task on `line` is. */
const boxOf = (view: EditorView, line: number) => {
  const mark = markOf(view, line);
  const style = getComputedStyle(mark, "::before");
  const rect = mark.getBoundingClientRect();
  const width = parseFloat(style.width);
  return {
    style,
    right: rect.right - parseFloat(style.right),
    width,
    shown: style.display !== "none" && style.content !== "none",
  };
};

/** Whether the raw `- [ ]` shows, rather than the box. */
const showsSource = (view: EditorView, line: number) => ({
  source: getComputedStyle(markOf(view, line)).visibility === "visible",
  box: boxOf(view, line).shown,
});

/** Where the character at `line`, `column` is drawn. */
const charBox = (view: EditorView, line: number, column: number): DOMRect => {
  const walker = document.createTreeWalker(lineAt(view, line), NodeFilter.SHOW_TEXT);
  let remaining = column;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text && remaining < node.length) {
      const range = document.createRange();
      range.setStart(node, remaining);
      range.setEnd(node, remaining + 1);
      return range.getClientRects()[0] ?? panic(`nothing drawn at ${line}:${column}`);
    }
    remaining -= node.textContent?.length ?? 0;
  }
  return panic(`no character at ${line}:${column}`);
};

const marginOf = (view: EditorView): number => view.element.getBoundingClientRect().left;

/** Clicks the middle of the box of the task on `line`. */
const clickBox = async (view: EditorView, line: number) => {
  const mark = markOf(view, line);
  const rect = mark.getBoundingClientRect();
  const box = boxOf(view, line);
  // The source under the box is hidden, which Playwright counts as not clickable; the box is not.
  await userEvent.click(mark, {
    position: { x: box.right - rect.left - box.width / 2, y: rect.height / 2 },
    force: true,
  });
};

describe("task lines", () => {
  test("a task's text is indented like a list item's; its box hangs marker-gap left of it", async () => {
    const view = mount("正文\n- [ ] 買咖啡豆\n  - [x] 第二層");
    await placeCaret(view, 0, 1);
    expect(snapshotOf(view).lines[1]?.kind.kind).toBe("task");
    expect(snapshotOf(view).lines[1]?.text).toBe("- [ ] 買咖啡豆");
    expect(charBox(view, 1, 6).left).toBeCloseTo(marginOf(view) + INDENT, 0);
    expect(charBox(view, 2, 8).left).toBeCloseTo(marginOf(view) + 2 * INDENT, 0);
    for (const line of [1, 2]) {
      expect(showsSource(view, line)).toEqual({ source: false, box: true });
      const textLeft = charBox(view, line, line === 1 ? 6 : 8).left;
      expect(boxOf(view, line).right).toBeCloseTo(textLeft - MARKER_GAP, 0);
      expect(boxOf(view, line).style.borderTopColor).toBe(INK_FAINT);
    }
  });

  test("a checked task's text is ink-meta, struck through in its own colour; an unchecked one's is ink, unstruck", async () => {
    const view = mount("- [x] 完成\n- [ ] 還沒");
    await placeCaret(view, 1, 8);
    const styleOf = (line: number) => getComputedStyle(lineAt(view, line));
    expect(styleOf(0).color).toBe(INK_META);
    expect(styleOf(0).textDecorationLine).toBe("line-through");
    expect(styleOf(0).textDecorationColor).toBe(INK_META);
    expect(styleOf(1).color).not.toBe(INK_META);
    expect(styleOf(1).textDecorationLine).toBe("none");
  });

  test("a cancelled task's text is ink-faint, struck through in its own colour", async () => {
    const view = mount("- [-] 取消\n- [ ] 還沒");
    await placeCaret(view, 1, 8);
    const style = getComputedStyle(lineAt(view, 0));
    expect(snapshotOf(view).lines[0]?.kind).toEqual({
      kind: "task",
      level: 1,
      taskState: "cancelled",
    });
    expect(style.color).toBe(INK_FAINT);
    expect(style.textDecorationLine).toBe("line-through");
    expect(style.textDecorationColor).toBe(INK_FAINT);
  });

  test("a cancelled task's box holds an ink-meta dash, half the box long and task-check-stroke thick, at its middle", async () => {
    const view = mount("- [-] 取消\n正文");
    await placeCaret(view, 1, 1);
    const box = boxOf(view, 0);
    expect(box.style.borderTopColor).toBe(INK_FAINT);
    const mark = markOf(view, 0);
    const rect = mark.getBoundingClientRect();
    const dash = getComputedStyle(mark, "::after");
    expect(dash.backgroundColor).toBe(INK_META);
    expect(parseFloat(dash.width)).toBeCloseTo(box.width / 2, 1);
    expect(parseFloat(dash.height)).toBeCloseTo(1.5, 1);
    const dashCenterX = rect.right - parseFloat(dash.right) - parseFloat(dash.width) / 2;
    expect(dashCenterX).toBeCloseTo(box.right - box.width / 2, 0);
    const centerY = (style: CSSStyleDeclaration) =>
      parseFloat(style.marginTop) + parseFloat(style.height) / 2;
    expect(centerY(dash)).toBeCloseTo(centerY(box.style), 0);
  });

  test("a cancelled task's dash grows with the text", async () => {
    const view = mount("- [-] 取消\n正文");
    await placeCaret(view, 1, 1);
    lineAt(view, 0).style.fontSize = "32px";
    expect(boxOf(view, 0).width).toBeCloseTo(25.6, 1);
    expect(parseFloat(getComputedStyle(markOf(view, 0), "::after").width)).toBeCloseTo(12.8, 1);
  });

  test("the line through a checked task misses its box and its subtasks", async () => {
    const view = mount("- [x] 完成\n  - [ ] 子任務\n正文");
    await placeCaret(view, 2, 1);
    // A line's text decoration is not drawn on its out-of-flow descendants,
    // so the hanging box, taken out of flow, stays unstruck.
    const mark = getComputedStyle(markOf(view, 0));
    expect(mark.position).toBe("absolute");
    expect(mark.textDecorationLine).toBe("none");
    expect(getComputedStyle(markOf(view, 0), "::before").textDecorationLine).toBe("none");
    const child = getComputedStyle(lineAt(view, 1));
    expect(child.textDecorationLine).toBe("none");
    expect(child.color).not.toBe(INK_META);
  });

  test("clicking the box checks and unchecks the task, changing one character, the caret staying put", async () => {
    const view = mount("正文\n- [ ] 一\n- [X] 二");
    await placeCaret(view, 0, 1);
    await clickBox(view, 1);
    await view.settled();
    expect(view.text()).toBe("正文\n- [x] 一\n- [X] 二");
    expect(view.state().selection).toEqual(caret(0, 1));
    expect(snapshotOf(view).selection).toEqual(caret(0, 1));
    await clickBox(view, 2);
    await view.settled();
    expect(view.text()).toBe("正文\n- [x] 一\n- [ ] 二");
    await clickBox(view, 1);
    await view.settled();
    expect(view.text()).toBe("正文\n- [ ] 一\n- [ ] 二");
    expect(view.state().selection).toEqual(caret(0, 1));
    expect(document.activeElement).toBe(view.element);
  });

  test("clicking a cancelled task's box opens it again, the caret staying put", async () => {
    const view = mount("正文\n- [-] 一\n  - [-] 二\n> - [-] 三");
    await placeCaret(view, 0, 1);
    await clickBox(view, 1);
    await view.settled();
    expect(view.text()).toBe("正文\n- [ ] 一\n  - [-] 二\n> - [-] 三");
    await clickBox(view, 2);
    await clickBox(view, 3);
    await view.settled();
    expect(view.text()).toBe("正文\n- [ ] 一\n  - [ ] 二\n> - [ ] 三");
    expect(view.state().selection).toEqual(caret(0, 1));
    expect(document.activeElement).toBe(view.element);
  });

  test("a cancelled task nested or in a quote is drawn like one at the top level", async () => {
    const view = mount("- [ ] 一\n  - [-] 二\n> - [-] 三\n正文");
    await placeCaret(view, 3, 1);
    for (const line of [1, 2]) {
      expect(snapshotOf(view).lines[line]?.kind).toMatchObject({
        kind: "task",
        taskState: "cancelled",
      });
      expect(getComputedStyle(lineAt(view, line)).color).toBe(INK_FAINT);
      expect(getComputedStyle(markOf(view, line), "::after").backgroundColor).toBe(INK_META);
      expect(boxOf(view, line).right).toBeCloseTo(charBox(view, line, 8).left - MARKER_GAP, 0);
    }
  });

  test("with the caret at the start of a cancelled task, its source - [-] shows, growing left", async () => {
    const view = mount("- [-] 取消\n正文");
    await placeCaret(view, 1, 1);
    const textLeft = charBox(view, 0, 6).left;
    const boxRight = boxOf(view, 0).right;
    await placeCaret(view, 0, 0);
    expect(showsSource(view, 0)).toEqual({ source: true, box: false });
    expect(markOf(view, 0).textContent).toBe("- [-]");
    expect(getComputedStyle(markOf(view, 0), "::after").display).toBe("none");
    expect(charBox(view, 0, 6).left).toBe(textLeft);
    expect(markOf(view, 0).getBoundingClientRect().right).toBeCloseTo(boxRight, 0);
  });

  test("with the caret at the start of a task, its faint source shows instead of the box, growing left", async () => {
    const view = mount("- [ ] 任務\n正文");
    await placeCaret(view, 1, 1);
    const textLeft = charBox(view, 0, 6).left;
    const boxRight = boxOf(view, 0).right;
    for (const column of [0, 3, 6]) {
      await placeCaret(view, 0, column);
      expect(showsSource(view, 0), `at ${column}`).toEqual({ source: true, box: false });
      expect(charBox(view, 0, 6).left).toBe(textLeft);
    }
    expect(markOf(view, 0).getBoundingClientRect().right).toBeCloseTo(boxRight, 0);
    expect(getComputedStyle(markOf(view, 0)).color).toBe(INK_FAINT);
    await placeCaret(view, 0, 7);
    expect(showsSource(view, 0)).toEqual({ source: false, box: true });
  });

  test("arrow keys step through the source one column at a time, and Home goes to the line start", async () => {
    const view = mount("正文\n- [ ] 任務");
    await placeCaret(view, 0, 2);
    await userEvent.keyboard("{ArrowRight}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 0));
    expect(snapshotOf(view).lines[1]?.showsSource).toBe(true);
    await placeCaret(view, 1, 8);
    await userEvent.keyboard("{Home}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 6));
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 4));
    await userEvent.keyboard("{Home}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 0));
  });

  test("a task in a quote hangs its box inside the quote and toggles like any other", async () => {
    const view = mount("正文\n> - [ ] 引用裡的任務");
    await placeCaret(view, 0, 1);
    expect(snapshotOf(view).lines[1]?.kind.kind).toBe("task");
    expect(charBox(view, 1, 8).left).toBeCloseTo(marginOf(view) + 2 * INDENT, 0);
    expect(boxOf(view, 1).right).toBeCloseTo(charBox(view, 1, 8).left - MARKER_GAP, 0);
    await clickBox(view, 1);
    await view.settled();
    expect(view.text()).toBe("正文\n> - [x] 引用裡的任務");
    expect(view.state().selection).toEqual(caret(0, 1));
  });

  test("Enter on a task starts an unchecked one; Enter on the empty task leaves the list", async () => {
    const view = mount("- [x] 一");
    await placeCaret(view, 0, 7);
    await userEvent.keyboard("{Enter}二{Enter}{Enter}正文");
    await view.settled();
    expect(view.text()).toBe("- [x] 一\n- [ ] 二\n正文");
    expect(snapshotOf(view).lines[1]?.kind.kind).toBe("task");
    expect(snapshotOf(view).lines[2]?.kind.kind).toBe("body");
  });

  test("Enter on a cancelled task starts an open one", async () => {
    const view = mount("- [-] 一");
    await placeCaret(view, 0, 7);
    await userEvent.keyboard("{Enter}二");
    await view.settled();
    expect(view.text()).toBe("- [-] 一\n- [ ] 二");
  });

  test("Tab nests a task a level in, its text moving one indent right", async () => {
    const view = mount("- [ ] 一\n- [ ] 二");
    await placeCaret(view, 1, 7);
    await userEvent.keyboard("{Tab}");
    await view.settled();
    expect(view.text()).toBe("- [ ] 一\n  - [ ] 二");
    expect(charBox(view, 1, 8).left).toBeCloseTo(marginOf(view) + 2 * INDENT, 0);
  });
});

describe("the layout does not jump", () => {
  const NOTE = [
    "任務之前的正文。",
    "- [ ] 第一個任務，寫得長一點讓它可以自動換行，看看游標經過的時候版面會不會動。English too.",
    "- [x] 已經完成的任務",
    "- [-] 取消的任務",
    "  - [ ] 第二層的 **粗體** 任務",
    "1. [X] 有序的任務",
    "- [ ] ",
    "> - [x] 引用裡的任務",
    "任務之後的正文。",
  ].join("\n");

  test("moving the caret through tasks and their boxes moves nothing", async () => {
    const view = mount(NOTE);
    await placeCaret(view, 0, 3);
    const before = measureLayout(view.element);
    for (const key of ["{ArrowDown}", "{Home}", "{ArrowRight}", "{End}", "{ArrowDown}", "{Home}"]) {
      await userEvent.keyboard(key);
      await view.settled();
      expect(measureLayout(view.element), `after ${key}`).toEqual(before);
    }
    for (let line = 0; line < 9; line++) {
      for (const column of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        if (column > (view.state().note.lines[line]?.text.length ?? 0)) continue;
        await placeCaret(view, line, column);
        expect(measureLayout(view.element), `at ${line}:${column}`).toEqual(before);
      }
    }
  });
});
