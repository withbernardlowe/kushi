import { afterEach, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import type { EditorView } from "./editor.ts";
import { inChromium, mountForTest as mount, placeCaret, unmountAll } from "./testing.ts";

afterEach(unmountAll);

const undoKeys = "{ControlOrMeta>}z{/ControlOrMeta}";
const redoKeys = "{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}";

/** Counts the editor's "text changed" notices from now on. */
const countChanges = (view: EditorView) => {
  let count = 0;
  view.onTextChange(() => {
    count += 1;
  });
  return () => count;
};

/** Pastes `text` as plain text, the way the browser fires a paste. */
const paste = (view: EditorView, text: string) => {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
  // Firefox drops `clipboardData` given to the constructor; set it on the event.
  Object.defineProperty(event, "clipboardData", { value: data });
  view.element.dispatchEvent(event);
};

describe("the text-changed notice", () => {
  test("comes for each key typed", async () => {
    const view = mount("");
    const changes = countChanges(view);
    await userEvent.keyboard("ab");
    await view.settled();
    expect(changes()).toBe(2);
  });

  test("comes for a paste", async () => {
    const view = mount("前");
    await placeCaret(view, 0, 1);
    const changes = countChanges(view);
    paste(view, "貼上");
    expect(view.text()).toBe("前貼上");
    expect(changes()).toBe(1);
  });

  test("comes for undo and redo", async () => {
    const view = mount("");
    await userEvent.keyboard("ab");
    await view.settled();
    const changes = countChanges(view);
    await userEvent.keyboard(undoKeys);
    await view.settled();
    expect(changes()).toBe(1);
    await userEvent.keyboard(redoKeys);
    await view.settled();
    expect(changes()).toBe(2);
  });

  test("does not come when only the caret moves", async () => {
    const view = mount("一二三\n四五六");
    const changes = countChanges(view);
    await userEvent.keyboard("{ArrowRight}{ArrowDown}{Shift>}{ArrowLeft}{/Shift}");
    await view.settled();
    await placeCaret(view, 1, 0);
    expect(changes()).toBe(0);
  });

  test("does not come for a key that changes nothing", async () => {
    const view = mount("一");
    const changes = countChanges(view);
    await userEvent.keyboard("{Backspace}");
    await view.settled();
    await userEvent.keyboard(undoKeys);
    await view.settled();
    expect(view.text()).toBe("一");
    expect(changes()).toBe(0);
  });

  test("stops once the listener unsubscribes", async () => {
    const view = mount("");
    let count = 0;
    const unsubscribe = view.onTextChange(() => {
      count += 1;
    });
    await userEvent.keyboard("a");
    await view.settled();
    unsubscribe();
    await userEvent.keyboard("b");
    await view.settled();
    expect(count).toBe(1);
  });

  test.runIf(inChromium)("comes once a composition ends, not while it goes on", async () => {
    const view = mount("");
    const changes = countChanges(view);
    await cdp().send("Input.imeSetComposition", { text: "ㄗ", selectionStart: 1, selectionEnd: 1 });
    await cdp().send("Input.imeSetComposition", {
      text: "ㄗˋ",
      selectionStart: 2,
      selectionEnd: 2,
    });
    expect(changes()).toBe(0);
    await cdp().send("Input.insertText", { text: "字" });
    await view.settled();
    expect(changes()).toBe(1);
    expect(view.text()).toBe("字");
  });
});
