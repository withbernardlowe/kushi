import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { EditorView } from "./index.ts";
import {
  lineAt,
  measureLayout,
  mountForTest as mount,
  mouse,
  placeCaret,
  unmountAll,
  ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  whileRunning,
} from "./testing.ts";
import { snapshotOf } from "./snapshot.ts";

afterEach(unmountAll);

const INK_FAINT = "rgb(179, 176, 170)";
const INK_QUOTE = "rgb(92, 90, 86)";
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

/** The computed style of the element the character at `line`, `column` is in. */
const styleAt = (view: EditorView, line: number, column: number): CSSStyleDeclaration =>
  getComputedStyle(textAt(view, line, column).node.parentElement ?? panic("no parent"));

/** The left edge of body text: where the text of a line with no indent starts. */
const marginOf = (view: EditorView): number => view.element.getBoundingClientRect().left;

describe("quotes", () => {
  test("each > indents the text one more indent, the first too", () => {
    const view = mount("正文\n> 一層\n> > 二層\n>>> 三層");
    const margin = marginOf(view);
    expect(charBox(view, 1, 2).left).toBeCloseTo(margin + INDENT, 0);
    expect(charBox(view, 2, 4).left).toBeCloseTo(margin + 2 * INDENT, 0);
    expect(charBox(view, 3, 4).left).toBeCloseTo(margin + 3 * INDENT, 0);
    expect(snapshotOf(view).lines[2]?.text).toBe("> > 二層");
  });

  test("each > is faint, its right edge marker-gap left of its level's text", () => {
    const view = mount("> 一層\n> > 二層");
    const margin = marginOf(view);
    expect(charBox(view, 0, 0).right).toBeCloseTo(margin + INDENT - MARKER_GAP, 0);
    expect(charBox(view, 1, 0).right).toBeCloseTo(margin + INDENT - MARKER_GAP, 0);
    expect(charBox(view, 1, 2).right).toBeCloseTo(margin + 2 * INDENT - MARKER_GAP, 0);
    expect(styleAt(view, 1, 0).color).toBe(INK_FAINT);
    expect(styleAt(view, 1, 2).color).toBe(INK_FAINT);
  });

  test("the text is ink-quote, with no line down its left side", () => {
    const view = mount("> 引用");
    expect(styleAt(view, 0, 2).color).toBe(INK_QUOTE);
    const line = getComputedStyle(lineAt(view, 0));
    expect(line.borderInlineStartStyle).toBe("none");
    expect(line.boxShadow).toBe("none");
  });

  test("an empty quote line is a whole line tall, like the quote around it", () => {
    const view = mount("> 一\n>\n> 二");
    const height = lineAt(view, 0).getBoundingClientRect().height;
    expect(lineAt(view, 1).getBoundingClientRect().height).toBeCloseTo(height, 0);
  });

  test("a long quote wraps under its own text, not under the >", () => {
    const long = "很長的引用".repeat(30);
    const view = mount(`> ${long}`);
    const first = charBox(view, 0, 2);
    expect(charBox(view, 0, long.length + 1).top).toBeGreaterThan(first.top);
    const range = document.createRange();
    range.selectNodeContents(textAt(view, 0, 2).node);
    const lefts = Array.from(range.getClientRects(), (rect) => Math.round(rect.left));
    expect(new Set(lefts)).toEqual(new Set([Math.round(first.left)]));
  });

  test("a list in a quote nests inside it, its marker hanging at its own level", () => {
    const view = mount("> - 項目\n>   - 第二層");
    const margin = marginOf(view);
    expect(charBox(view, 0, 4).left).toBeCloseTo(margin + 2 * INDENT, 0);
    expect(charBox(view, 0, 2).right).toBeCloseTo(margin + 2 * INDENT - MARKER_GAP, 0);
    expect(charBox(view, 0, 0).right).toBeCloseTo(margin + INDENT - MARKER_GAP, 0);
    expect(charBox(view, 1, 6).left).toBeCloseTo(margin + 3 * INDENT, 0);
    expect(styleAt(view, 0, 4).color).toBe(INK_QUOTE);
  });

  test("bold and links in a quote show as anywhere else", () => {
    const view = mount("> 有**粗體**和[連結](https://example.com)");
    expect(styleAt(view, 0, 5).fontWeight).toBe("700");
    const line = snapshotOf(view).lines[0];
    expect(line?.links.map(({ from, to }) => line.text.slice(from, to))).toEqual([
      "[連結](https://example.com)",
    ]);
  });

  test("a callout is drawn as a quote, its [!note] plain text", () => {
    const view = mount("> [!note] 標題");
    expect(charBox(view, 0, 2).left).toBeCloseTo(marginOf(view) + INDENT, 0);
    expect(styleAt(view, 0, 2).color).toBe(INK_QUOTE);
  });
});

describe("editing a quote", () => {
  test("Enter continues the quote at its depth, and Enter on an empty line leaves it", async () => {
    const view = mount("> > 一");
    await placeCaret(view, 0, 5);
    await userEvent.keyboard("{Enter}二{Enter}{Enter}正文");
    await view.settled();
    expect(view.text()).toBe("> > 一\n> > 二\n正文");
    expect(snapshotOf(view).lines[1]?.kind.kind).toBe("quote");
    expect(snapshotOf(view).lines[2]?.kind.kind).toBe("body");
  });
});

describe("the layout does not jump", () => {
  const NOTE = [
    "引用之前的正文。",
    "> 第一層的引用，寫得長一點讓它可以自動換行，看看游標經過的時候版面會不會動。English words too.",
    ">",
    "> > 第二層的 **粗體** 引用",
    "> - 引用裡的清單",
    ">   - 第二層",
    "> [!note] 提示",
    "引用之後的正文。",
  ].join("\n");

  // 16 presses, each checked before the next, so one call to the browser
  // each (see ONE_CALL_AT_A_TIME_TIMEOUT_MS).
  test(
    "moving the caret through quotes and their > moves nothing",
    async ({ signal }) => {
      const view = mount(NOTE);
      await placeCaret(view, 0, 3);
      const before = measureLayout(view.element);
      const keys = [
        "{ArrowDown}",
        "{Home}",
        "{ArrowRight}",
        "{End}",
        ...Array<string>(7).fill("{ArrowDown}"),
        "{Home}",
        "{ArrowLeft}",
        "{ArrowUp}",
        "{Home}",
        "{ArrowLeft}",
      ];
      for (const key of whileRunning(signal, keys)) {
        await userEvent.keyboard(key);
        await view.settled();
        expect(measureLayout(view.element), `after ${key}`).toEqual(before);
      }
      for (let line = 0; line < 8; line++) {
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

describe("dragging the mouse left over a nested quote's >s", () => {
  test("selects from the > nearest the pointer on its right, not only once past the outermost", async () => {
    const view = mount("> > 引用文字\n正文");
    view.element.parentElement?.style.setProperty("padding-inline-start", "80px");
    await placeCaret(view, 1, 0);
    const line = lineAt(view, 0).getBoundingClientRect();
    const y = line.top + line.height / 2;
    const selected = (anchor: number, focus: number) => ({
      anchor: { line: 0, column: anchor },
      focus: { line: 0, column: focus },
    });
    await mouse.down(charBox(view, 0, 6).left + 1, y);
    await view.settled();
    expect(view.state().selection).toEqual(selected(6, 6));
    // Between the outer > and the inner one: the inner > and what follows it are selected.
    await mouse.move(charBox(view, 0, 2).left - 2, y);
    await view.settled();
    expect(view.state().selection).toEqual(selected(6, 2));
    // Past the outer >: the whole line from its start.
    await mouse.move(charBox(view, 0, 0).left - 10, y);
    await view.settled();
    expect(view.state().selection).toEqual(selected(6, 0));
    await mouse.up(charBox(view, 0, 0).left - 10, y);
    await view.settled();
  });
});
