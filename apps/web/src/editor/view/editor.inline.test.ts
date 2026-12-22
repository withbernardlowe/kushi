import { afterEach, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./index.ts";
import { snapshotOf } from "./snapshot.ts";
import {
  lineAt,
  measureLayout,
  mountForTest as mount,
  ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  placeCaret,
  inChromium,
  unmountAll,
  whileRunning,
} from "./testing.ts";

afterEach(unmountAll);

/** What line `index` is drawn as. */
const lineOf = (view: EditorView, index: number) =>
  snapshotOf(view).lines[index] ?? panic(`no line ${index}`);

const INK = "rgb(54, 52, 49)";
const INK_FAINT = "rgb(170, 168, 165)";
const CODE_BG = "rgb(228, 226, 222)";
const INK_META = "rgb(146, 144, 141)";
const HIGHLIGHT = "rgba(68, 99, 138, 0.16)";
const LINE_STRONG = "rgb(197, 195, 191)";

/** The computed style of the character at `line`, `column`. */
const styleAt = (view: EditorView, line: number, column: number): CSSStyleDeclaration => {
  const walker = document.createTreeWalker(lineAt(view, line), NodeFilter.SHOW_TEXT);
  let remaining = column;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (remaining < length) {
      return getComputedStyle(node.parentElement ?? panic("a text node without a parent"));
    }
    remaining -= length;
  }
  return panic(`no character at ${line}:${column}`);
};

/** The computed colour a token resolves to in `view`, such as "rgb(1, 2, 3)". */
const tokenColor = (view: EditorView, token: string): string => {
  const probe = document.createElement("span");
  probe.style.color = `var(${token})`;
  (view.element.parentElement ?? panic("an editor without a host")).append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
};

describe("inline styles", () => {
  test("**bold** is weight 700; its ** are faint", () => {
    const view = mount("一段**粗體**文字");
    expect(lineOf(view, 0).text).toBe("一段**粗體**文字");
    expect(styleAt(view, 0, 4).fontWeight).toBe("700");
    expect(styleAt(view, 0, 0).fontWeight).not.toBe("700");
    for (const column of [2, 3, 6, 7]) expect(styleAt(view, 0, column).color).toBe(INK_FAINT);
    expect(styleAt(view, 0, 4).color).toBe(INK);
  });

  test("*em* is upright with a dotted ink-muted underline; its * are faint", () => {
    const view = mount("*強調 emphasis*");
    const style = styleAt(view, 0, 1);
    expect(style.fontStyle).toBe("normal");
    expect(style.textDecorationLine).toBe("underline");
    expect(style.textDecorationStyle).toBe("dotted");
    expect(style.textDecorationThickness).toBe("1px");
    expect(style.textDecorationColor).toBe(tokenColor(view, "--ink-muted"));
    // 0.3em of the body font size.
    expect(Number.parseFloat(style.textUnderlineOffset)).toBeCloseTo(
      0.3 * Number.parseFloat(style.fontSize),
      1,
    );
    // Em keeps the body face: no kai, no italic face.
    expect(style.fontFamily).toBe(getComputedStyle(lineAt(view, 0)).fontFamily);
    // Nothing is ever slanted by synthesis.
    expect(style.fontSynthesisStyle).toBe("none");
    expect(styleAt(view, 0, 0).color).toBe(INK_FAINT);
    expect(styleAt(view, 0, 12).color).toBe(INK_FAINT);
  });

  // The editor's own font setting, which picks font-sans, font-serif or
  // font-mono; generic families stand in for them here.
  test.each(["sans-serif", "serif", "monospace"])(
    "*em* looks the same whichever font the body uses (%s): that face, upright, dotted underline",
    (family) => {
      const view = mount("*強調 emphasis*");
      view.element.style.fontFamily = family;
      const style = styleAt(view, 0, 1);
      expect(style.fontFamily).toBe(family);
      expect(style.fontStyle).toBe("normal");
      expect(style.textDecorationStyle).toBe("dotted");
      expect(style.textEmphasisStyle).toBe("none");
    },
  );

  test("***bold em*** is weight 700 with the dotted underline", () => {
    const view = mount("***粗強調***");
    const style = styleAt(view, 0, 4);
    expect(style.fontWeight).toBe("700");
    expect(style.fontStyle).toBe("normal");
    expect(style.textDecorationLine).toBe("underline");
    expect(style.textDecorationStyle).toBe("dotted");
  });

  test("the editor ships no kai face", () => {
    mount("*強調*");
    const kai = [...document.fonts].filter((face) => face.family.includes("LXGW"));
    expect(kai).toEqual([]);
  });

  test("`code` is mono at .88em on code-bg, its backticks faint", () => {
    const view = mount("用 `git log` 看");
    const code = styleAt(view, 0, 3);
    expect(code.fontFamily).toContain("monospace");
    // .88 of the 16px body; Firefox rounds font sizes to 1/60 px.
    expect(Number.parseFloat(code.fontSize)).toBeCloseTo(16 * 0.88, 1);
    const box = lineAt(view, 0).querySelector(".kushi-code") ?? panic("no code element");
    expect(box.textContent).toBe("`git log`");
    expect(getComputedStyle(box).backgroundColor).toBe(CODE_BG);
    expect(styleAt(view, 0, 2).color).toBe(INK_FAINT);
    expect(styleAt(view, 0, 10).color).toBe(INK_FAINT);
  });

  test("==highlight== has the highlight background; its == are faint", () => {
    const view = mount("一段==螢光==文字");
    const box = lineAt(view, 0).querySelector(".kushi-highlight") ?? panic("no highlight element");
    expect(box.textContent).toBe("==螢光==");
    expect(getComputedStyle(box).backgroundColor).toBe(HIGHLIGHT);
    expect(styleAt(view, 0, 4).color).toBe(INK);
    for (const column of [2, 3, 6, 7]) expect(styleAt(view, 0, column).color).toBe(INK_FAINT);
  });

  test("~~strike~~ is ink-meta with an ink-faint line through it; its ~~ are faint", () => {
    const view = mount("一段~~刪除~~文字");
    const text = styleAt(view, 0, 4);
    expect(text.color).toBe(INK_META);
    expect(text.textDecorationLine).toBe("line-through");
    expect(text.textDecorationColor).toBe(INK_FAINT);
    for (const column of [2, 3, 6, 7]) expect(styleAt(view, 0, column).color).toBe(INK_FAINT);
    expect(styleAt(view, 0, 0).textDecorationLine).toBe("none");
  });

  test("a divider is its faint --- followed by a thin line-strong rule to the end of the line", () => {
    const view = mount("上一段\n---\n下一段");
    const line = lineAt(view, 1);
    expect(lineOf(view, 1).text).toBe("---");
    expect(styleAt(view, 1, 0).color).toBe(INK_FAINT);
    const mark = line.firstElementChild ?? panic("no mark");
    const rule = getComputedStyle(mark, "::after");
    expect(rule.borderBlockStartColor).toBe(LINE_STRONG);
    expect(rule.borderBlockStartWidth).toBe("1px");
    // The rule starts a small gap after the --- and runs past the end of the
    // line, which clips it there.
    const dashes = document.createRange();
    dashes.selectNodeContents(mark.firstChild ?? panic("no --- text"));
    const ruleLeft =
      dashes.getBoundingClientRect().right + Number.parseFloat(rule.marginInlineStart);
    expect(ruleLeft).toBeGreaterThan(dashes.getBoundingClientRect().right);
    expect(ruleLeft + Number.parseFloat(rule.width)).toBeGreaterThan(
      line.getBoundingClientRect().right,
    );
    expect(getComputedStyle(line).overflowX).toBe("clip");
    // As tall as a body line, give or take Firefox's float rounding.
    expect(line.getBoundingClientRect().height).toBeCloseTo(
      lineAt(view, 0).getBoundingClientRect().height,
      3,
    );
  });

  test("a table's | and delimiter row are faint; cell text is ink", () => {
    const view = mount("| 名稱 | 值 |\n|---|---|\n| 甲 | 一 |");
    for (const column of [0, 5, 9]) expect(styleAt(view, 0, column).color).toBe(INK_FAINT);
    expect(styleAt(view, 0, 2).color).toBe(INK);
    for (const column of [0, 3, 8]) expect(styleAt(view, 1, column).color).toBe(INK_FAINT);
  });

  test("unclosed * and ** and 2*3*4 are drawn as plain text", () => {
    const view = mount("**未閉合\n*也是\n2*3*4");
    for (const line of [0, 1, 2]) {
      const { text, spans } = lineOf(view, line);
      expect(spans).toEqual([{ from: 0, to: text.length, role: "text", styles: [] }]);
      expect(styleAt(view, line, 0).color).toBe(INK);
    }
  });

  test("typing * on the next line leaves this line's drawing alone", async () => {
    const view = mount("開頭*斜\n");
    const before = lineOf(view, 0);
    await placeCaret(view, 1, 0);
    await userEvent.keyboard("*");
    await view.settled();
    expect(view.text()).toBe("開頭*斜\n*");
    expect(lineOf(view, 0)).toEqual(before);
  });
});

describe("the layout does not jump", () => {
  const NOTE = [
    "## 有**粗體**的標題",
    "一段有**粗體**、*斜體 italic*、`inline code` 的文字，寫得長一點讓它可以自動換行，看看游標經過的時候版面會不會動。",
    "**粗*斜*粗** 和 ***都有*** 還有 `a*b`",
    "有==螢光==、~~刪除線~~、==~~兩者~~== 和 **==粗螢光==**",
    "---",
    "| 名稱 | 值 |",
    "|---|---|",
    "",
    "最後一行。",
  ].join("\n");

  // 17 presses, each checked before the next, so one call to the browser
  // each (see ONE_CALL_AT_A_TIME_TIMEOUT_MS).
  test(
    "moving the caret anywhere outside styled text, a divider and a table included, moves nothing",
    async ({ signal }) => {
      const view = mount(NOTE);
      await placeCaret(view, 8, 0);
      // The kai face swapping in once it loads moves text; that is not the caret.
      await document.fonts.ready;
      const before = measureLayout(view.element);
      for (const [line, text] of NOTE.split("\n").entries()) {
        // Everywhere but in styled text or right at its edges, where its marks show.
        const styled = lineOf(view, line).inlineMarks;
        const outside = Array.from({ length: text.length + 1 }, (_, column) => column).filter(
          (column) => !styled.some(({ from, to }) => from <= column && column <= to),
        );
        for (const column of whileRunning(signal, outside)) {
          await placeCaret(view, line, column);
          expect(measureLayout(view.element), `at ${line}:${column}`).toEqual(before);
        }
      }
      await placeCaret(view, 4, 0);
      for (const key of whileRunning(signal, [
        ...Array<string>(12).fill("{ArrowRight}"),
        "{ArrowDown}",
        "{End}",
        "{ArrowUp}",
        "{Home}",
        "{ArrowUp}",
      ])) {
        await userEvent.keyboard(key);
        await view.settled();
        expect(measureLayout(view.element), `after ${key}`).toEqual(before);
      }
    },
    ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  );
});

describe("editing a line with inline styles", () => {
  test("clicking a divider's rule puts the caret on the divider's line", async () => {
    const view = mount("上一段\n---\n\n下一段");
    await placeCaret(view, 3, 0);
    const line = lineAt(view, 1);
    const { width, height } = line.getBoundingClientRect();
    await userEvent.click(line, { position: { x: width - 20, y: height / 2 } });
    await view.settled();
    expect(view.state().selection.focus.line).toBe(1);
  });

  test("typing inside bold adds bold text; typing the closing * turns the text into em", async () => {
    const view = mount("**粗體** 和 *斜");
    await placeCaret(view, 0, 4);
    await userEvent.keyboard("ab");
    await view.settled();
    expect(view.text()).toBe("**粗體ab** 和 *斜");
    expect(styleAt(view, 0, 5).fontWeight).toBe("700");
    expect(styleAt(view, 0, 12).textDecorationLine).toBe("none");
    await placeCaret(view, 0, 13);
    await userEvent.keyboard("*");
    await view.settled();
    expect(view.text()).toBe("**粗體ab** 和 *斜*");
    expect(styleAt(view, 0, 12).textDecorationLine).toBe("underline");
    expect(view.state().selection).toEqual(caret(0, 14));
  });

  test.runIf(inChromium)(
    "composing inside bold puts the composed text in the bold text",
    async () => {
      const view = mount("**粗體**\n下一行");
      await placeCaret(view, 0, 3);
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
      expect(view.text()).toBe("**粗新體**\n下一行");
      expect(styleAt(view, 0, 3).fontWeight).toBe("700");
      expect(view.state().selection).toEqual(caret(0, 4));
    },
  );

  test("Shift+arrows select across marks and typing replaces the selection", async () => {
    const view = mount("前**粗體**後");
    await placeCaret(view, 0, 1);
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{/Shift}");
    await view.settled();
    expect(view.state().selection).toEqual({
      anchor: { line: 0, column: 1 },
      focus: { line: 0, column: 5 },
    });
    await userEvent.keyboard("X");
    await view.settled();
    expect(view.text()).toBe("前X**後");
  });
});
