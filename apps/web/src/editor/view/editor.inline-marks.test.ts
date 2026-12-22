import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret, type Position, type Selection } from "@kushi/core/editor/core/index.ts";
import { type EditorView, mountEditor } from "./editor.ts";
import { commit, compose } from "./performance-testing.ts";
import { snapshotOf } from "./snapshot.ts";
import {
  inChromium,
  lineAt,
  measureLayout,
  mountForTest as mount,
  mouse,
  ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  placeCaret,
  unmountAll,
  whileRunning,
  withClipboard,
} from "./testing.ts";

afterEach(unmountAll);

const INK_FAINT = "rgb(170, 168, 165)";

/** What line `line` shows on screen: hidden source is left out. */
const shown = (view: EditorView, line: number): string => lineAt(view, line).innerText;

const range = (anchor: [number, number], focus: [number, number]): Selection => ({
  anchor: { line: anchor[0], column: anchor[1] },
  focus: { line: focus[0], column: focus[1] },
});

const selectRange = async (view: EditorView, selection: Selection) => {
  view.select(selection);
  await view.settled();
  expect(view.state().selection).toEqual(selection);
};

const press = async (view: EditorView, keys: string) => {
  await userEvent.keyboard(keys);
  await view.settled();
};

/** The text node on `line` that is exactly `text`. */
const textNode = (view: EditorView, line: number, text: string): Text => {
  const walker = document.createTreeWalker(lineAt(view, line), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text && node.data === text) return node;
  }
  return panic(`no text ${text} on line ${line}`);
};

/** The box of character `index` of the text node `text` on `line`. */
const boxOf = (view: EditorView, line: number, text: string, index = 0): DOMRect => {
  const character = document.createRange();
  const node = textNode(view, line, text);
  character.setStart(node, index);
  character.setEnd(node, index + 1);
  return character.getBoundingClientRect();
};

const middle = (box: DOMRect) => box.top + box.height / 2;

/** Every position of `text`, in order. */
const positionsIn = (text: string): Position[] =>
  text
    .split("\n")
    .flatMap((content, line) =>
      Array.from({ length: content.length + 1 }, (_, column) => ({ line, column })),
    );

describe("inline marks show only while the selection touches their text", () => {
  test.each([
    { source: "**粗體**", text: "粗體" },
    { source: "*強調*", text: "強調" },
    { source: "==螢光==", text: "螢光" },
    { source: "~~刪除~~", text: "刪除" },
    { source: "`code`", text: "code" },
  ])("$source", async ({ source, text }) => {
    const line = `一段${source}文字`;
    const view = mount(`${line}\n一段\n下一行`);
    await placeCaret(view, 2, 0);
    expect(snapshotOf(view).lines[0]?.text).toBe(line);
    expect(shown(view, 0)).toBe(`一段${text}文字`);
    // The marks take no room: the styled text starts right after the two characters
    // before it, but for the eighth of a character between Chinese and English.
    const textStart = lineAt(view, 1).getBoundingClientRect().left + 32;
    expect(boxOf(view, 0, text).left - textStart).toBeLessThan(3);
    const end = 2 + source.length;
    for (let column = 0; column <= line.length; column++) {
      await placeCaret(view, 0, column);
      const touched = column >= 2 && column <= end;
      expect(shown(view, 0), `at ${column}`).toBe(touched ? line : `一段${text}文字`);
    }
    await placeCaret(view, 0, 2);
    const marks = lineAt(view, 0).querySelectorAll(".kushi-inline-mark");
    expect(marks).toHaveLength(2);
    for (const mark of marks) expect(getComputedStyle(mark).color).toBe(INK_FAINT);
  });

  test("a note just opened shows none", () => {
    const view = mount("一**粗**");
    expect(shown(view, 0)).toBe("一粗");
  });

  test("nested styles each go by their own range", async () => {
    const view = mount("前**粗體裡有==螢光==**後\n下一行");
    await placeCaret(view, 1, 0);
    expect(shown(view, 0)).toBe("前粗體裡有螢光後");
    await placeCaret(view, 0, 5);
    expect(shown(view, 0)).toBe("前**粗體裡有螢光**後");
    await placeCaret(view, 0, 11);
    expect(shown(view, 0)).toBe("前**粗體裡有==螢光==**後");
  });

  test("styles inside a link and around one each go by their own range", async () => {
    const view = mount("看[甲**粗**乙](https://a.b)字\n看**甲[文](https://a.b)乙**字\n下一行");
    await placeCaret(view, 2, 0);
    expect([shown(view, 0), shown(view, 1)]).toEqual(["看甲粗乙字", "看甲文乙字"]);
    await placeCaret(view, 0, 12);
    expect(shown(view, 0)).toBe("看[甲粗乙](https://a.b)字");
    await placeCaret(view, 0, 5);
    expect(shown(view, 0)).toBe("看[甲**粗**乙](https://a.b)字");
    await placeCaret(view, 1, 3);
    expect(shown(view, 1)).toBe("看**甲文乙**字");
    await placeCaret(view, 1, 6);
    expect(shown(view, 1)).toBe("看**甲[文](https://a.b)乙**字");
  });

  test("source that belongs to no pair always shows", async () => {
    const view = mount(
      "**未閉合\n---\n| 甲 | 乙 |\n圖 ![[a.png]] 字\n# 標題 #\n```js\n碼\n```\n最後",
    );
    await placeCaret(view, 8, 0);
    expect([0, 1, 2, 3, 5, 7].map((line) => shown(view, line).trimEnd())).toEqual([
      "**未閉合",
      "---",
      "| 甲 | 乙 |",
      "圖 ![[a.png]] 字",
      "```js",
      "```",
    ]);
    expect(shown(view, 4)).toContain("標題 #");
  });

  test("typing the closing marks keeps them shown while the caret is beside them", async () => {
    const view = mount("一**粗*\n下一行");
    await placeCaret(view, 0, 5);
    await press(view, "*");
    expect(view.text()).toBe("一**粗**\n下一行");
    expect(shown(view, 0)).toBe("一**粗**");
    await press(view, "字");
    expect(shown(view, 0)).toBe("一粗字");
  });
});

describe("selecting", () => {
  const NOTE = "一**粗體**二*斜*三\n四==螢==五\n六`碼`七\n~~八~~";

  test("every range the selection touches expands, even in part and across lines", async () => {
    const view = mount(NOTE);
    // From inside the bold text to inside the highlight.
    await selectRange(view, range([0, 4], [1, 4]));
    expect([0, 1, 2, 3].map((line) => shown(view, line))).toEqual([
      "一**粗體**二*斜*三",
      "四==螢==五",
      "六碼七",
      "八",
    ]);
    await press(view, "{ArrowRight}");
    expect(view.state().selection).toEqual(caret(1, 4));
    expect([0, 1, 2, 3].map((line) => shown(view, line))).toEqual([
      "一粗體二斜三",
      "四==螢==五",
      "六碼七",
      "八",
    ]);
  });

  test("Select All expands them all, and what is copied is the source", async () => {
    const view = mount(NOTE);
    await placeCaret(view, 0, 0);
    await press(view, "{ControlOrMeta>}a{/ControlOrMeta}");
    expect([0, 1, 2, 3].map((line) => shown(view, line))).toEqual(NOTE.split("\n"));
    let copied = "";
    document.addEventListener(
      "copy",
      (event) => (copied = event.clipboardData?.getData("text/plain") ?? ""),
      { once: true },
    );
    await withClipboard(() => userEvent.copy());
    expect(copied).toBe(NOTE);
  });
});

describe("moving the caret with the keyboard", () => {
  const NOTE = [
    "**粗**",
    "前**粗*斜*粗**後*斜*`碼`",
    "- ==螢==",
    "~~刪~~字",
    "看**[文](u)**",
    "# **標**題*尾*",
    "[文](u)",
  ].join("\n");

  test.for([
    { key: "{ArrowRight}", shift: false },
    { key: "{ArrowLeft}", shift: false },
    { key: "{ArrowRight}", shift: true },
    { key: "{ArrowLeft}", shift: true },
  ])(
    "$key (Shift: $shift) stops at every column of the source, hidden or not",
    { timeout: ONE_CALL_AT_A_TIME_TIMEOUT_MS },
    async ({ key, shift }, { signal }) => {
      const view = mount(NOTE);
      const forward = positionsIn(NOTE);
      const path = key === "{ArrowRight}" ? forward : forward.toReversed();
      const [first = panic("no position"), ...rest] = path;
      await placeCaret(view, first.line, first.column);
      for (const next of whileRunning(signal, rest)) {
        await press(view, shift ? `{Shift>}${key}{/Shift}` : key);
        expect(view.state().selection).toEqual({ anchor: shift ? first : next, focus: next });
      }
    },
  );

  test("End and Home go past the hidden marks at a line's ends, so typing there is outside them", async () => {
    const view = mount("**粗**中**體**\n- ==螢==\n下一行");
    await placeCaret(view, 0, 6);
    await press(view, "{End}");
    expect(view.state().selection).toEqual(caret(0, 11));
    await placeCaret(view, 0, 6);
    await press(view, "{End}字");
    expect(view.text().split("\n")[0]).toBe("**粗**中**體**字");
    await placeCaret(view, 0, 11);
    await press(view, "{Home}");
    expect(view.state().selection).toEqual(caret(0, 0));
    await placeCaret(view, 1, 2);
    await press(view, "{End}{Home}");
    expect(view.state().selection).toEqual(caret(1, 2));
  });

  test("↑ on the first row leaves the editor though the row starts with hidden marks", async () => {
    let left = 0;
    const view = mount("**粗**體字\n下一行", { onUpFromTop: () => (left += 1) > 0 });
    await placeCaret(view, 0, 7);
    await press(view, "{ArrowUp}");
    expect(left).toBe(1);
  });

  test("↓ and ↑ keep the column they started from past a short line that ends in bold", async () => {
    const view = mount("一二三四五六七八\n一**二**\n一二三四五六七八");
    await placeCaret(view, 0, 6);
    await press(view, "{ArrowDown}{ArrowDown}");
    expect(view.state().selection).toEqual(caret(2, 6));
  });

  test("deleting the word after styled text leaves its hidden marks", async () => {
    const view = mount("**粗體** word");
    await placeCaret(view, 0, 11);
    await press(view, "{Control>}{Backspace}{/Control}");
    expect(view.text().trimEnd()).toBe("**粗體**");
    const other = mount("word**粗體**");
    await placeCaret(other, 0, 0);
    await press(other, "{Control>}{Delete}{/Control}");
    expect(other.text()).toBe("**粗體**");
  });
});

describe("selecting with the mouse", () => {
  // Wide enough to wrap: showing the marks of the lines above adds a row.
  const NOTE = `前面**粗體字**中間==螢光筆==後面\n${"**粗**、".repeat(13)}\n最後*一行*在這裡`;

  test("while the button is held nothing moves, so the selection only follows the pointer", async () => {
    const view = mount(NOTE);
    view.element.style.inlineSize = "420px";
    await placeCaret(view, 2, 0);
    const before = measureLayout(view.element);
    const from = boxOf(view, 0, "前面", 1);
    const to = boxOf(view, 2, "在這裡", 1);
    await mouse.down(from.left + 1, middle(from));
    const columns: number[] = [];
    // Along the first line, through both styled ranges, there and still.
    for (let x = from.left + 1; x < boxOf(view, 0, "後面", 1).left; x += 6) {
      await mouse.move(x, middle(from));
      await view.settled();
      columns.push(view.state().selection.focus.column);
      expect(measureLayout(view.element)).toEqual(before);
    }
    expect(columns).toEqual(columns.toSorted((a, b) => a - b));
    // Down over the line that would wrap differently; jitter in place changes nothing.
    await mouse.move(to.left + 1, middle(to));
    await view.settled();
    const reached = view.state().selection;
    expect(reached.focus.line).toBe(2);
    for (const x of [0, 1, 0, 1]) {
      await mouse.move(to.left + 1 + x, middle(to));
      await view.settled();
      expect(view.state().selection).toEqual(reached);
    }
    expect(measureLayout(view.element)).toEqual(before);
    await mouse.up(to.left + 2, middle(to));
    await view.settled();
    expect(view.state().selection).toEqual(reached);
    expect([0, 1, 2].map((line) => shown(view, line))).toEqual(NOTE.split("\n"));
  });

  test("a click with a shaky hand places the caret and selects nothing", async () => {
    const view = mount("前面**粗體字**後面\n下一行");
    await placeCaret(view, 1, 0);
    const at = boxOf(view, 0, "粗體字", 1);
    await mouse.down(at.left + 2, middle(at));
    await mouse.move(at.left + 3, middle(at));
    await mouse.up(at.left + 3, middle(at));
    await view.settled();
    expect(view.state().selection).toEqual(caret(0, 5));
    expect(shown(view, 0)).toBe("前面**粗體字**後面");
  });

  test("Ctrl/Cmd+click on a link in a note never focused shows no source", async () => {
    // The last test's editor is gone with the selection in it, and Firefox tells of
    // that late: let it, or this editor hears it as a selection of its own.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    const host = document.body.appendChild(document.createElement("div"));
    // The link preview reads it once the pointer is on the link.
    host.style.setProperty("--duration-hover-delay", "500ms");
    const view = mountEditor(host, "**粗**和[文](javascript:0)");
    try {
      const link = lineAt(view, 0).querySelector(".kushi-link") ?? panic("no link");
      await userEvent.click(link, { modifiers: ["ControlOrMeta"] });
      await view.settled();
      expect(shown(view, 0)).toBe("粗和文");
    } finally {
      view.destroy();
    }
  });

  test("a click past the end of a line that ends in bold is after its marks", async () => {
    const view = mount("前面**粗體**\n下一行");
    await placeCaret(view, 1, 0);
    const end = boxOf(view, 0, "粗體", 1);
    await mouse.click(end.right + 60, middle(end));
    await view.settled();
    expect(view.state().selection).toEqual(caret(0, 8));
    await press(view, "字");
    expect(view.text()).toBe("前面**粗體**字\n下一行");
  });

  test("dragging across a whole line takes the marks at its ends", async () => {
    const view = mount("**粗**中*斜*\n下一行");
    await placeCaret(view, 1, 0);
    const from = boxOf(view, 0, "粗");
    const to = boxOf(view, 0, "斜");
    await mouse.down(from.left + 1, middle(from));
    await mouse.move(to.left, middle(to));
    await mouse.move(to.right + 40, middle(to));
    await mouse.up(to.right + 40, middle(to));
    await view.settled();
    expect(view.state().selection).toEqual(range([0, 0], [0, 9]));
  });
});

describe.runIf(inChromium)("composing at the marks", () => {
  // Once the text is committed, the caret is past it, so the marks it no longer touches collapse.
  test.each([
    { where: "before the opening **", column: 1, after: "前注音**粗**後" },
    { where: "after the opening **", column: 3, after: "前**注音粗**後" },
    { where: "before the closing **", column: 4, after: "前**粗注音**後" },
    { where: "after the closing **", column: 6, after: "前**粗**注音後", then: "前粗注音後" },
  ])(
    "$where, the marks stay shown and nothing is lost",
    async ({ column, after, then = after }) => {
      const view = mount("前**粗**後\n下一行");
      await placeCaret(view, 0, column);
      for (const text of ["ㄓ", "ㄓㄨˋ", "注音"]) {
        await compose(text);
        expect(shown(view, 0).match(/\*/g)).toHaveLength(4);
        expect(shown(view, 0)).toContain(text);
      }
      await commit("注音");
      await view.settled();
      expect(view.text()).toBe(`${after}\n下一行`);
      expect(shown(view, 0)).toBe(then);
      expect(view.state().selection).toEqual(caret(0, column + 2));
    },
  );
});
