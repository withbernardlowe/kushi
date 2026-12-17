import { afterEach, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./index.ts";
import { snapshotOf } from "./snapshot.ts";
import {
  inChromium,
  lineAt,
  lineElements,
  mountForTest,
  placeCaret,
  unmountAll,
} from "./testing.ts";

afterEach(unmountAll);

/** The raw text of each line on screen. */
const lineTexts = (view: EditorView): string[] => snapshotOf(view).lines.map(({ text }) => text);

describe("showing a note", () => {
  test("draws one element per line of raw text, Markdown shown as plain text", () => {
    const view = mountForTest("# 標題\n**粗體**\n\n- 清單");
    expect(lineTexts(view)).toEqual(["# 標題", "**粗體**", "", "- 清單"]);
  });

  test("keeps trailing spaces visible as part of the line", () => {
    const view = mountForTest("a  \nb");
    expect(lineTexts(view)[0]).toBe("a  ");
  });

  test.runIf(inChromium)(
    "body text turns to weight 400 only below 1.5 device pixels per CSS pixel",
    async () => {
      mountForTest("正文");
      // Emulating a pixel ratio from the test does not re-evaluate the test
      // frame's stylesheets, only matchMedia, so ask matchMedia whether the
      // rule that turns body text to 400 applies at each ratio.
      const regularBody = [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules])
        .find(
          (rule): rule is CSSMediaRule =>
            rule instanceof CSSMediaRule &&
            [...rule.cssRules].some(
              (inner) =>
                inner instanceof CSSStyleRule &&
                inner.selectorText === ".kushi-editor" &&
                inner.style.fontWeight === "400",
            ),
        );
      const condition = regularBody?.conditionText ?? panic("no rule turns body text to 400");
      const regularAt = async (deviceScaleFactor: number) => {
        await cdp().send("Emulation.setDeviceMetricsOverride", {
          width: 0,
          height: 0,
          deviceScaleFactor,
          mobile: false,
        });
        await expect.poll(() => devicePixelRatio).toBe(deviceScaleFactor);
        return matchMedia(condition).matches;
      };
      try {
        expect(await regularAt(1)).toBe(true);
        expect(await regularAt(1.25)).toBe(true);
        expect(await regularAt(1.5)).toBe(false);
        expect(await regularAt(2)).toBe(false);
      } finally {
        await cdp().send("Emulation.clearDeviceMetricsOverride");
      }
    },
  );
});

describe("typing", () => {
  test("letters, digits and punctuation appear where the caret is", async () => {
    const view = mountForTest("ab\ncd");
    await placeCaret(view, 0, 1);
    await userEvent.keyboard("Xy 12,.!");
    await view.settled();
    expect(view.text()).toBe("aXy 12,.!b\ncd");
    expect(lineTexts(view)[0]).toBe("aXy 12,.!b");
    expect(view.state().selection).toEqual(caret(0, 9));
  });

  test("clicking a line puts the caret on it", async () => {
    const view = mountForTest("first line\nsecond line\nthird line");
    await userEvent.click(lineAt(view, 1), { position: { x: 1, y: 5 } });
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 0));
    await userEvent.keyboard("Z");
    await view.settled();
    expect(view.text()).toBe("first line\nZsecond line\nthird line");
  });

  test("redraws only the lines an edit touched", async () => {
    const view = mountForTest("one\ntwo\nthree");
    const [first, second, third] = lineElements(view);
    await placeCaret(view, 1, 3);
    await userEvent.keyboard("!");
    await view.settled();
    // The same elements: the lines were not redrawn.
    const after = lineElements(view);
    expect(after[0]).toBe(first);
    expect(after[2]).toBe(third);
    expect(lineTexts(view)[1]).toBe("two!");
    expect(second).toBeDefined();
  });
});

describe("deleting", () => {
  test("Backspace and Delete remove whole graphemes", async () => {
    const view = mountForTest("a👩‍👩‍👧éb");
    await placeCaret(view, 0, "a👩‍👩‍👧".length);
    await userEvent.keyboard("{Backspace}");
    await view.settled();
    expect(view.text()).toBe("aéb");
    await userEvent.keyboard("{Delete}");
    await view.settled();
    expect(view.text()).toBe("ab");
    expect(lineTexts(view)[0]).toBe("ab");
  });

  test("Backspace at the start of a line joins it to the line above", async () => {
    const view = mountForTest("one\ntwo\nthree");
    await placeCaret(view, 1, 0);
    await userEvent.keyboard("{Backspace}");
    await view.settled();
    expect(view.text()).toBe("onetwo\nthree");
    expect(lineTexts(view)).toEqual(["onetwo", "three"]);
    expect(view.state().selection).toEqual(caret(0, 3));
  });
});

describe("line breaks and paragraphs", () => {
  test("Enter inserts one newline; the new line sits right below, with no paragraph gap", async () => {
    const view = mountForTest("abcd");
    await placeCaret(view, 0, 2);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.text()).toBe("ab\ncd");
    expect(view.state().selection).toEqual(caret(1, 0));
    const [top, bottom] = lineElements(view).map((line) => line.getBoundingClientRect());
    expect(bottom?.top).toBeCloseTo(top?.bottom ?? Number.NaN, 1);
  });

  test("a blank line is only paragraph-gap tall, and every blank line in a row is kept", () => {
    const view = mountForTest("para one\n\n\n\npara two");
    const gap = Number.parseFloat(getComputedStyle(lineAt(view, 0)).fontSize) * 0.9;
    for (const index of [1, 2, 3]) {
      expect(lineAt(view, index).getBoundingClientRect().height).toBeCloseTo(gap, 0);
    }
    expect(lineAt(view, 0).getBoundingClientRect().height).toBeGreaterThan(gap * 1.5);
  });

  test("the caret can stop on a blank line and text typed there lands on it", async () => {
    const view = mountForTest("one\n\n\ntwo");
    await userEvent.click(lineAt(view, 2));
    await view.settled();
    expect(view.state().selection).toEqual(caret(2, 0));
    await userEvent.keyboard("x");
    await view.settled();
    expect(view.text()).toBe("one\n\nx\ntwo");
  });
});

describe("the caret", () => {
  test("is drawn 2px wide where the selection is, on text and on a blank line", async () => {
    const view = mountForTest("abc\n\nxyz");
    const drawn = () =>
      document.querySelector<HTMLElement>(".kushi-caret") ?? panic("no caret drawn");
    await placeCaret(view, 2, 1);
    expect(drawn().hidden).toBe(false);
    expect(drawn().getBoundingClientRect().width).toBe(2);
    const range = document.createRange();
    range.setStart(lineAt(view, 2).firstChild ?? panic("no text"), 1);
    expect(drawn().getBoundingClientRect().left).toBeCloseTo(range.getBoundingClientRect().left, 0);

    await placeCaret(view, 1, 0);
    expect(drawn().getBoundingClientRect().top).toBeCloseTo(
      lineAt(view, 1).getBoundingClientRect().top,
      0,
    );
  });

  test("is hidden while text is selected or the editor is not focused", async () => {
    const view = mountForTest("abc");
    view.select({ anchor: { line: 0, column: 0 }, focus: { line: 0, column: 2 } });
    expect(document.querySelector<HTMLElement>(".kushi-caret")?.hidden).toBe(true);
    await placeCaret(view, 0, 1);
    view.element.blur();
    await expect.poll(() => document.querySelector<HTMLElement>(".kushi-caret")?.hidden).toBe(true);
  });
});

describe("moving the caret with the keyboard", () => {
  test("arrow keys, Home and End move natively and the model follows", async () => {
    const view = mountForTest("hello\nworld");
    await placeCaret(view, 0, 2);
    await userEvent.keyboard("{ArrowRight}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(0, 3));
    await userEvent.keyboard("{ArrowDown}");
    await view.settled();
    expect(view.state().selection.focus.line).toBe(1);
    await userEvent.keyboard("{End}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 5));
    await userEvent.keyboard("{Home}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 0));
    await userEvent.keyboard("{ArrowLeft}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(0, 5));
  });
});

describe("dragging and dropping text", () => {
  /** Fires an event the way the browser does for a drag, and says whether it was cancelled. */
  const fire = (view: EditorView, event: Event): boolean => {
    view.element.dispatchEvent(event);
    return event.defaultPrevented;
  };

  test("dropping text into the note changes nothing", () => {
    const view = mountForTest("ab");
    view.select(caret(0, 1));
    const data = new DataTransfer();
    data.setData("text/plain", "dropped");
    const init = { dataTransfer: data, bubbles: true, cancelable: true };
    expect(fire(view, new DragEvent("drop", init))).toBe(true);
    const input = new InputEvent("beforeinput", { ...init, inputType: "insertFromDrop" });
    expect(fire(view, input)).toBe(true);
    expect(view.text()).toBe("ab");
  });

  test("dragging selected text out of the note neither starts nor deletes anything", () => {
    const view = mountForTest("abcd");
    view.select({ anchor: { line: 0, column: 1 }, focus: { line: 0, column: 3 } });
    const init = { bubbles: true, cancelable: true };
    expect(fire(view, new DragEvent("dragstart", init))).toBe(true);
    const input = new InputEvent("beforeinput", { ...init, inputType: "deleteByDrag" });
    expect(fire(view, input)).toBe(true);
    expect(view.text()).toBe("abcd");
  });
});
