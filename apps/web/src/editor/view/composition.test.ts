import { afterEach, describe, expect, test } from "vitest";
import { cdp } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./index.ts";
import { snapshotOf } from "./snapshot.ts";
import { inChromium, lineAt, mountForTest, placeCaret, unmountAll } from "./testing.ts";

// IME composition is simulated over CDP: `Input.imeSetComposition` starts or
// updates a composition (an empty string cancels it), `Input.insertText`
// commits it. See docs/agents/editor-input.md.

afterEach(unmountAll);

/** The raw text of each line on screen. */
const lineTexts = (view: EditorView): string[] => snapshotOf(view).lines.map(({ text }) => text);

const kindOfLine = (view: EditorView, index: number) => snapshotOf(view).lines[index]?.kind;

/** Shows `text` as the composition in progress, the way an IME does for each key. */
const compose = (text: string) =>
  cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

/** Ends the composition with `text`, as picking a candidate does. */
const commit = (text: string) => cdp().send("Input.insertText", { text });

/**
 * Presses `key` while composing. A real IME swallows the key: the page sees
 * a keydown with keyCode 229, then the key's effect on the composition.
 */
const pressDuringComposition = async (key: "Enter" | "Escape", effect: () => Promise<unknown>) => {
  await cdp().send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Process",
    code: key,
    windowsVirtualKeyCode: 229,
    nativeVirtualKeyCode: 229,
  });
  await effect();
  await cdp().send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code: key,
    windowsVirtualKeyCode: key === "Enter" ? 13 : 27,
  });
};

describe.runIf(inChromium)("composing with an IME", () => {
  test("a composed word goes into the note where the caret was", async () => {
    const view = mountForTest("我想\n下一行");
    await placeCaret(view, 0, 2);
    await compose("ㄓ");
    await compose("ㄓㄨˋ");
    await compose("注音");
    await commit("注音");
    await view.settled();
    expect(view.text()).toBe("我想注音\n下一行");
    expect(view.state().selection).toEqual(caret(0, 4));
    expect(lineTexts(view)[0]).toBe("我想注音");
  });

  test("Enter while composing only picks the candidate: no new line", async () => {
    const view = mountForTest("一\n二");
    await placeCaret(view, 0, 1);
    await compose("ㄓㄨˋ");
    await compose("注");
    await pressDuringComposition("Enter", () => commit("注"));
    await view.settled();
    expect(view.text()).toBe("一注\n二");
    expect(snapshotOf(view).lines).toHaveLength(2);
    expect(view.state().selection).toEqual(caret(0, 2));
  });

  test("Enter while composing in a list item only picks the candidate: no new item", async () => {
    const view = mountForTest("- 一");
    await placeCaret(view, 0, 3);
    await compose("ㄓㄨˋ");
    await compose("注");
    await pressDuringComposition("Enter", () => commit("注"));
    await view.settled();
    expect(view.text()).toBe("- 一注");
    expect(snapshotOf(view).lines).toHaveLength(1);
    expect(view.state().selection).toEqual(caret(0, 4));
  });

  test("Enter while composing in a quote only picks the candidate: the quote does not continue", async () => {
    const view = mountForTest("> 一");
    await placeCaret(view, 0, 3);
    await compose("ㄓㄨˋ");
    await compose("注");
    await pressDuringComposition("Enter", () => commit("注"));
    await view.settled();
    expect(view.text()).toBe("> 一注");
    expect(snapshotOf(view).lines).toHaveLength(1);
    expect(view.state().selection).toEqual(caret(0, 4));
  });

  test("Backspace while composing removes only Zhuyin, never the text before it", async () => {
    const view = mountForTest("已經確定");
    await placeCaret(view, 0, 4);
    await compose("ㄉ");
    await compose("ㄉㄜ");
    await compose("ㄉ"); // Backspace
    await compose(""); // Backspace again: nothing left to compose
    await view.settled();
    expect(view.text()).toBe("已經確定");
    expect(lineTexts(view)[0]).toBe("已經確定");
    expect(view.state().selection).toEqual(caret(0, 4));
  });

  test("Esc half-way through leaves nothing of the composition behind", async () => {
    const view = mountForTest("前\n後");
    await placeCaret(view, 0, 1);
    await compose("ㄓㄨ");
    await compose("注");
    await pressDuringComposition("Escape", () => compose(""));
    await view.settled();
    expect(view.text()).toBe("前\n後");
    expect(lineTexts(view)[0]).toBe("前");
    expect(view.state().selection).toEqual(caret(0, 1));
  });

  test.each([
    {
      where: "at the start of a line",
      text: "上\n下文",
      line: 1,
      column: 0,
      after: "上\n注音下文",
    },
    { where: "on a blank line", text: "上\n\n下", line: 1, column: 0, after: "上\n注音\n下" },
    { where: "in an empty note", text: "", line: 0, column: 0, after: "注音" },
    { where: "after #", text: "# ", line: 0, column: 2, after: "# 注音" },
    { where: "right after #", text: "#", line: 0, column: 1, after: "#注音" },
    { where: "after -", text: "- ", line: 0, column: 2, after: "- 注音" },
    { where: "at the end of the last line", text: "a\nb", line: 1, column: 1, after: "a\nb注音" },
  ])("works $where", async ({ text, line, column, after }) => {
    const view = mountForTest(text);
    await placeCaret(view, line, column);
    await compose("ㄓ");
    await compose("注音");
    await commit("注音");
    await view.settled();
    expect(view.text()).toBe(after);
    expect(lineTexts(view)[line]).toBe(after.split("\n")[line]);
    expect(view.state().selection).toEqual(caret(line, column + 2));
  });

  test("the composing line is not redrawn, and its Markdown is judged only once committed", async () => {
    const view = mountForTest("上\n\n下");
    await placeCaret(view, 1, 0);
    const composing = lineAt(view, 1);
    expect(kindOfLine(view, 1)).toEqual({ kind: "blank" });
    await compose("ㄓ");
    await compose("注");
    // The same element: the line was not redrawn.
    expect(lineAt(view, 1)).toBe(composing);
    expect(kindOfLine(view, 1)).toEqual({ kind: "blank" });
    await commit("注");
    await view.settled();
    expect(kindOfLine(view, 1)).toEqual({ kind: "body" });
  });

  test("the drawn caret follows the composed text", async () => {
    const view = mountForTest("abc");
    await placeCaret(view, 0, 3);
    const drawn = () =>
      document.querySelector<HTMLElement>(".kushi-caret") ?? panic("no caret drawn");
    const before = drawn().getBoundingClientRect().left;
    await compose("注音");
    await expect.poll(() => drawn().getBoundingClientRect().left).toBeGreaterThan(before + 20);
    // End the composition, so the check after the test compares a settled screen.
    await commit("注音");
  });

  test.each([
    {
      where: "within a line",
      selection: { anchor: { line: 0, column: 1 }, focus: { line: 0, column: 3 } },
      after: "a注d\nxyz",
    },
    {
      where: "across lines",
      selection: { anchor: { line: 1, column: 1 }, focus: { line: 0, column: 2 } },
      after: "ab注yz",
    },
  ])("composing over a selection $where replaces it", async ({ selection, after }) => {
    const view = mountForTest("abcd\nxyz");
    view.select(selection);
    await view.settled();
    expect(view.state().selection).toEqual(selection);
    await compose("ㄓ");
    await compose("注");
    await commit("注");
    await view.settled();
    expect(view.text()).toBe(after);
    expect(lineTexts(view)).toEqual(after.split("\n"));
    const column = after.indexOf("注") + 1;
    expect(view.state().selection).toEqual(caret(0, column));
  });
});
