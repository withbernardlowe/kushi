import { afterEach, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { caret } from "@kushi/core/editor/core/index.ts";
import { CARET_CLASS } from "./caret.ts";
import { snapshotOf } from "./snapshot.ts";
import {
  lineElements,
  mountForTest as mount,
  placeCaret,
  inChromium,
  unmountAll,
} from "./testing.ts";

afterEach(unmountAll);

const isApple = /Mac|iPhone|iPad/.test(navigator.userAgent);

const undoKeys = "{ControlOrMeta>}z{/ControlOrMeta}";
const redoKeys = "{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}";

/** Ends a composition with `text`, as picking a candidate does. */
const composeAndCommit = async (text: string) => {
  await cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
  await cdp().send("Input.insertText", { text });
};

describe("undo and redo with the keyboard", () => {
  test("Ctrl+Z (Cmd+Z) undoes a run of typing at once, the caret back where it was", async () => {
    const view = mount("前\n後");
    await placeCaret(view, 0, 1);
    await userEvent.keyboard("abc");
    await view.settled();
    expect(view.text()).toBe("前abc\n後");
    await userEvent.keyboard(undoKeys);
    await view.settled();
    expect(view.text()).toBe("前\n後");
    expect(view.state().selection).toEqual(caret(0, 1));
  });

  test("Ctrl+Shift+Z (Cmd+Shift+Z) redoes, the caret after the redone text", async () => {
    const view = mount("前");
    await placeCaret(view, 0, 1);
    await userEvent.keyboard("ab");
    await view.settled();
    await userEvent.keyboard(undoKeys);
    await view.settled();
    await userEvent.keyboard(redoKeys);
    await view.settled();
    expect(view.text()).toBe("前ab");
    expect(view.state().selection).toEqual(caret(0, 3));
  });

  test.skipIf(isApple)("Ctrl+Y redoes too", async () => {
    const view = mount("");
    await userEvent.keyboard("ab");
    await view.settled();
    await userEvent.keyboard(undoKeys);
    await view.settled();
    await userEvent.keyboard("{Control>}y{/Control}");
    await view.settled();
    expect(view.text()).toBe("ab");
  });

  test("Enter is a step of its own, apart from the typing around it", async () => {
    const view = mount("");
    await userEvent.keyboard("ab{Enter}cd");
    await view.settled();
    await userEvent.keyboard(undoKeys);
    await view.settled();
    expect(view.text()).toBe("ab\n");
    await userEvent.keyboard(undoKeys);
    await view.settled();
    expect(view.text()).toBe("ab");
    await userEvent.keyboard(undoKeys);
    await view.settled();
    expect(view.text()).toBe("");
  });

  test("redraws only the lines that change", async () => {
    const view = mount("一\n二\n三\n四");
    await placeCaret(view, 1, 1);
    await userEvent.keyboard("x");
    await view.settled();
    const before = lineElements(view);
    await userEvent.keyboard(undoKeys);
    await view.settled();
    const after = lineElements(view);
    expect(snapshotOf(view).lines.map(({ text }) => text)).toEqual(["一", "二", "三", "四"]);
    // Only the changed line is a new element.
    expect(after.filter((line, index) => line !== before[index])).toEqual([after[1]]);
    await userEvent.keyboard(redoKeys);
    await view.settled();
    const redone = lineElements(view);
    expect(redone.filter((line, index) => line !== after[index])).toEqual([redone[1]]);
  });

  test.runIf(inChromium)(
    "text from a composition joins the typing around it in one step",
    async () => {
      const view = mount("");
      await userEvent.keyboard("a");
      await view.settled();
      await composeAndCommit("字");
      await view.settled();
      await userEvent.keyboard("b");
      await view.settled();
      expect(view.text()).toBe("a字b");
      await userEvent.keyboard(undoKeys);
      await view.settled();
      expect(view.text()).toBe("");
    },
  );

  test("the keys do nothing while composing", async () => {
    const view = mount("");
    await userEvent.keyboard("a");
    await view.settled();
    view.element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        ctrlKey: !isApple,
        metaKey: isApple,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(view.text()).toBe("a");
  });

  test("scrolls back to the caret", async () => {
    const view = mount(Array.from({ length: 200 }, (_, index) => `第 ${index} 行`).join("\n"));
    await placeCaret(view, 199, 0);
    await userEvent.keyboard("x");
    await view.settled();
    window.scrollTo(0, 0);
    await userEvent.keyboard(undoKeys);
    await view.settled();
    const drawn = view.element.parentElement?.querySelector(`.${CARET_CLASS}`);
    const box = drawn?.getBoundingClientRect();
    expect(box?.top).toBeGreaterThanOrEqual(0);
    // Scrolled flush with the bottom edge, give or take sub-pixel rounding.
    expect(box?.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
  });
});

describe("undo and redo from the browser's menus", () => {
  const dispatch = (element: HTMLElement, inputType: string) =>
    element.dispatchEvent(
      new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true }),
    );

  test("historyUndo and historyRedo undo and redo", async () => {
    const view = mount("");
    await userEvent.keyboard("ab");
    await view.settled();
    dispatch(view.element, "historyUndo");
    await view.settled();
    expect(view.text()).toBe("");
    dispatch(view.element, "historyRedo");
    await view.settled();
    expect(view.text()).toBe("ab");
  });
});
