import { afterEach, describe, expect, test, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./index.ts";
import { snapshotOf } from "./snapshot.ts";
import {
  lineAt,
  lineElements,
  measureLayout,
  mountForTest as mount,
  mouse,
  placeCaret,
  inChromium,
  unmountAll,
  whileRunning,
} from "./testing.ts";

afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

/** The element that draws the code block line `line` is in, or null outside one. */
const blockOf = (view: EditorView, line: number): HTMLElement | null =>
  lineAt(view, line).closest<HTMLElement>(".kushi-code-block");

/** The kind each line is drawn as. */
const kindsOf = (view: EditorView): string[] => snapshotOf(view).lines.map(({ kind }) => kind.kind);

const copyButtonOf = (view: EditorView, line: number): HTMLElement =>
  blockOf(view, line)?.querySelector<HTMLElement>("button") ?? panic(`no copy button at ${line}`);

const NOTE = ["正文", "```ts", "const a = 1;", "# 不是標題", "```", "後面"].join("\n");

describe("code blocks", () => {
  test("the lines from ``` to ``` are one block: note-code on code-bg with radius-md", () => {
    const view = mount(NOTE);
    const block = blockOf(view, 1) ?? panic("no code block");
    for (const line of [2, 3, 4]) expect(blockOf(view, line)).toBe(block);
    expect(blockOf(view, 0)).toBeNull();
    expect(blockOf(view, 5)).toBeNull();
    const style = getComputedStyle(block);
    expect(style.backgroundColor).toBe("rgb(228, 226, 222)");
    expect(style.borderRadius).toBe("6px");
    for (const line of [1, 2, 3, 4]) {
      const lineStyle = getComputedStyle(lineAt(view, line));
      expect(lineStyle.fontFamily).toBe("monospace");
      expect(lineStyle.fontSize).toBe("14px");
    }
    expect(snapshotOf(view).lines.map(({ text }) => text)).toEqual(NOTE.split("\n"));
  });

  test("the ``` lines and the language name are faint; the content is shown as written", () => {
    const view = mount(NOTE);
    const faint = "rgb(170, 168, 165)";
    for (const line of [1, 4]) {
      const mark = lineAt(view, line).querySelector(".kushi-mark") ?? panic("no mark");
      expect(mark.textContent).toBe(line === 1 ? "```ts" : "```");
      expect(getComputedStyle(mark).color).toBe(faint);
    }
    const content = snapshotOf(view).lines[3];
    expect(content?.kind).toEqual({ kind: "code-block", part: "content" });
    expect(content?.spans).toEqual([{ from: 0, to: 6, role: "text", styles: [] }]);
    expect(getComputedStyle(lineAt(view, 3)).fontWeight).toBe("400");
  });

  test("the code font is mono whichever font the body text uses", () => {
    const view = mount(NOTE);
    view.element.style.fontFamily = "serif";
    expect(getComputedStyle(lineAt(view, 0)).fontFamily).toBe("serif");
    expect(getComputedStyle(lineAt(view, 2)).fontFamily).toBe("monospace");
  });

  test("an opening ``` alone leaves the note below as it is (ADR 0005)", () => {
    const view = mount("```\n# 標題\n正文");
    expect(blockOf(view, 0)).toBeNull();
    expect(kindsOf(view).slice(0, 2)).toEqual(["body", "heading"]);
  });

  test("typing the closing ``` redraws the lines it encloses and no others; deleting it undoes that", async () => {
    const view = mount("前\n```\n# 標題\n正文\n\n後");
    const [before, , , , , after] = lineElements(view);
    await placeCaret(view, 4, 0);
    await userEvent.keyboard("```");
    await view.settled();
    expect(view.text()).toBe("前\n```\n# 標題\n正文\n```\n後");
    expect(kindsOf(view)).toEqual([
      "body",
      "code-block",
      "code-block",
      "code-block",
      "code-block",
      "body",
    ]);
    expect(lineAt(view, 0)).toBe(before);
    expect(lineAt(view, 5)).toBe(after);
    expect(blockOf(view, 1)).toBe(blockOf(view, 4));
    expect(view.state().selection).toEqual(caret(4, 3));

    await userEvent.keyboard("{Backspace}");
    await view.settled();
    expect(kindsOf(view)).toEqual(["body", "body", "heading", "body", "body", "body"]);
    expect(blockOf(view, 1)).toBeNull();
    expect(lineAt(view, 0)).toBe(before);
    expect(lineAt(view, 5)).toBe(after);
    expect(snapshotOf(view).lines).toHaveLength(6);
    expect(view.element.querySelector(".kushi-code-block")).toBeNull();
  });

  test("editing a line inside a block redraws only that line", async () => {
    const view = mount("```\na\nb\n```");
    const others = [0, 1, 3].map((line) => lineAt(view, line));
    await placeCaret(view, 2, 1);
    await userEvent.keyboard("c");
    await view.settled();
    expect(view.text()).toBe("```\na\nbc\n```");
    expect([0, 1, 3].map((line) => lineAt(view, line))).toEqual(others);
    expect(blockOf(view, 2)).toBe(blockOf(view, 0));
  });

  test("Enter in a code block is a plain line break that stays in the block", async () => {
    const view = mount("```\n- 項目\n```");
    await placeCaret(view, 1, 4);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.text()).toBe("```\n- 項目\n\n```");
    expect(view.state().selection).toEqual(caret(2, 0));
    expect(blockOf(view, 2)).toBe(blockOf(view, 0));
    await userEvent.keyboard("x");
    await view.settled();
    expect(view.text()).toBe("```\n- 項目\nx\n```");
  });

  test("code wider than the text column scrolls inside the block; the column keeps its width", async () => {
    const short = mount("```\nx\n```");
    const width = short.element.getBoundingClientRect().width;
    await unmountAll();
    const view = mount(`\`\`\`\n${"const wide = 1; ".repeat(40)}\n\`\`\`\n正文`);
    expect(view.element.getBoundingClientRect().width).toBe(width);
    const block = blockOf(view, 1) ?? panic("no code block");
    expect(block.getBoundingClientRect().width).toBeLessThanOrEqual(width);
    const scroller = lineAt(view, 1).parentElement ?? panic("no scroller");
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    // It does not wrap: as tall as the one-line ``` line.
    expect(lineAt(view, 1).getBoundingClientRect().height).toBe(
      lineAt(view, 0).getBoundingClientRect().height,
    );
    await placeCaret(view, 1, 200);
    await expect.poll(() => scroller.scrollLeft).toBeGreaterThan(0);
  });

  test("hovering shows 複製 at the top right within duration-reveal", async () => {
    const view = mount(NOTE);
    const button = copyButtonOf(view, 2);
    expect(button.textContent).toBe("複製");
    expect(getComputedStyle(button).opacity).toBe("0");
    expect(getComputedStyle(button).transitionDuration).toBe("0.12s");
    await userEvent.hover(lineAt(view, 2));
    await expect.poll(() => getComputedStyle(button).opacity).toBe("1");
    const block = (blockOf(view, 2) ?? panic("no block")).getBoundingClientRect();
    const box = button.getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(block.right);
    expect(box.top).toBeGreaterThanOrEqual(block.top);
    expect(box.right).toBeGreaterThan(block.right - 50);
    expect(box.top).toBeLessThan(block.top + 20);
  });

  test("複製 copies the block's content without the ``` lines, and leaves the caret alone", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const view = mount("正文\r\n```ts\r\nconst a = 1;\r\n\r\nb\r\n```\r\n");
    await placeCaret(view, 0, 1);
    await userEvent.hover(lineAt(view, 2));
    await userEvent.click(copyButtonOf(view, 2));
    await view.settled();
    expect(writeText).toHaveBeenCalledWith("const a = 1;\r\n\r\nb");
    expect(view.state().selection).toEqual(caret(0, 1));
    expect(view.text()).toBe("正文\r\n```ts\r\nconst a = 1;\r\n\r\nb\r\n```\r\n");
  });

  test("the block keeps 8px above its first line and below its last, and its lines are 24px tall", () => {
    const view = mount(NOTE);
    const block = (blockOf(view, 1) ?? panic("no code block")).getBoundingClientRect();
    const rects = [1, 2, 3, 4].map((line) => lineAt(view, line).getBoundingClientRect());
    for (const rect of rects) expect(rect.height).toBeCloseTo(24, 1);
    expect((rects[0] ?? panic("no line")).top - block.top).toBeCloseTo(8, 1);
    expect(block.bottom - (rects[3] ?? panic("no line")).bottom).toBeCloseTo(8, 1);
    expect(block.top).toBeCloseTo(lineAt(view, 0).getBoundingClientRect().bottom, 1);
    expect(block.bottom).toBeCloseTo(lineAt(view, 5).getBoundingClientRect().top, 1);
  });

  test("a click in the block goes to the character under it, and one in the room above or below to the ``` line there", async () => {
    const view = mount(NOTE);
    const block = (blockOf(view, 1) ?? panic("no code block")).getBoundingClientRect();
    /** The middle of the character at `column` of `line`, whose text is one node. */
    const middleOf = (line: number, column: number) => {
      const walker = document.createTreeWalker(lineAt(view, line), NodeFilter.SHOW_TEXT);
      const text = walker.nextNode() ?? panic(`no text on ${line}`);
      const range = document.createRange();
      range.setStart(text, column);
      range.setEnd(text, column + 1);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, y: rect.top + rect.height / 2 };
    };
    for (const line of [1, 2, 3, 4]) {
      const { left, y } = middleOf(line, 2);
      await mouse.click(left + 1, y);
      await view.settled();
      expect(view.state().selection).toEqual(caret(line, 2));
      const drawn = document.querySelector(".kushi-caret") ?? panic("no caret drawn");
      const box = drawn.getBoundingClientRect();
      expect(box.left).toBeCloseTo(left, 0);
      expect(Math.abs(box.top + box.height / 2 - y)).toBeLessThan(1);
    }
    for (const [line, y] of [
      [1, block.top + 3],
      [4, block.bottom - 3],
    ] as const) {
      await mouse.click(middleOf(line, 2).left + 1, y);
      await view.settled();
      expect(view.state().selection.focus.line).toBe(line);
    }
  });

  test("dragging from the block's first line to the room under its last selects all it passes", async () => {
    const view = mount(NOTE);
    const block = (blockOf(view, 1) ?? panic("no code block")).getBoundingClientRect();
    const first = lineAt(view, 1).getBoundingClientRect();
    await mouse.down(first.left + 1, first.top + first.height / 2);
    await mouse.move(first.left + 60, block.top + block.height / 2);
    await mouse.move(first.left + 200, block.bottom - 3);
    await mouse.up(first.left + 200, block.bottom - 3);
    await view.settled();
    expect(view.state().selection).toEqual({
      anchor: { line: 1, column: 0 },
      focus: { line: 4, column: 3 },
    });
  });

  test("moving the caret through a code block moves nothing", async ({ signal }) => {
    const view = mount(NOTE);
    await placeCaret(view, 5, 0);
    await document.fonts.ready;
    const before = measureLayout(view.element);
    for (const [line, text] of NOTE.split("\n").entries()) {
      for (const column of whileRunning(signal, text.length + 1)) {
        await placeCaret(view, line, column);
        expect(measureLayout(view.element), `at ${line}:${column}`).toEqual(before);
      }
    }
    await placeCaret(view, 0, 0);
    for (const key of ["{ArrowDown}", "{ArrowDown}", "{End}", "{ArrowDown}", "{ArrowDown}"]) {
      await userEvent.keyboard(key);
      await view.settled();
      expect(measureLayout(view.element), `after ${key}`).toEqual(before);
    }
  });

  test.runIf(inChromium)("composing in a code block puts the text in the code line", async () => {
    const view = mount("```\nab\n```");
    await placeCaret(view, 1, 1);
    const compose = (text: string) =>
      cdp().send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    await compose("ㄒ");
    await compose("新");
    await cdp().send("Input.insertText", { text: "新" });
    await view.settled();
    expect(view.text()).toBe("```\na新b\n```");
    expect(blockOf(view, 1)).toBe(blockOf(view, 0));
    expect(view.state().selection).toEqual(caret(1, 2));
  });
});
