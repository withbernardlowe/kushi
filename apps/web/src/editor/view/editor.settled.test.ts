import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./editor.ts";
import { commit, compose, pasteText } from "./performance-testing.ts";
import { snapshotOf } from "./snapshot.ts";
import { inChromium, lineAt, mountForTest, placeCaret, unmountAll } from "./testing.ts";

afterEach(unmountAll);

const lineTexts = (view: EditorView): string[] => snapshotOf(view).lines.map(({ text }) => text);

/** Whether each line shows its hidden source. */
const showingSource = (view: EditorView): boolean[] =>
  snapshotOf(view).lines.map(({ showsSource }) => showsSource);

/** The first text node inside `element`. */
const firstTextIn = (element: Element): Node =>
  document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode() ??
  panic("no text in the element");

/** Whether `promise` has settled by the time the tasks queued so far and the next frame have run. */
const settlesWithinAFrame = async (promise: Promise<void>): Promise<boolean> => {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  return done;
};

describe("settled", () => {
  test("after typing, the model and the screen have the typed text", async () => {
    const view = mountForTest("one");
    await placeCaret(view, 0, 3);
    await userEvent.keyboard("two");
    await view.settled();
    expect(view.text()).toBe("onetwo");
    expect(view.state().selection).toEqual(caret(0, 6));
    expect(lineTexts(view)).toEqual(["onetwo"]);
  });

  test("after a new line, the model and the screen have both lines", async () => {
    const view = mountForTest("onetwo");
    await placeCaret(view, 0, 3);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.text()).toBe("one\ntwo");
    expect(view.state().selection).toEqual(caret(1, 0));
    expect(lineTexts(view)).toEqual(["one", "two"]);
  });

  test("after a paste, the model and the screen have the pasted text", async () => {
    const view = mountForTest("one");
    await placeCaret(view, 0, 3);
    await pasteText(view, " two\nthree");
    await view.settled();
    expect(view.text()).toBe("one two\nthree");
    expect(view.state().selection).toEqual(caret(1, 5));
    expect(lineTexts(view)).toEqual(["one two", "three"]);
  });

  test("after a delete, the model and the screen have lost the character", async () => {
    const view = mountForTest("one\ntwo");
    await placeCaret(view, 1, 0);
    await userEvent.keyboard("{Backspace}");
    await view.settled();
    expect(view.text()).toBe("onetwo");
    expect(view.state().selection).toEqual(caret(0, 3));
    expect(lineTexts(view)).toEqual(["onetwo"]);
  });

  test("after the caret moves, the selectionchange it fires has been handled", async () => {
    const view = mountForTest("first\n# Heading");
    await placeCaret(view, 0, 0);
    await view.settled();
    await userEvent.keyboard("{ArrowDown}");
    await view.settled();
    expect(view.state().selection.focus.line).toBe(1);
    expect(showingSource(view)).toEqual([false, true]);
  });

  test("waits for the selectionchange of a selection the browser moved", async () => {
    const view = mountForTest("first\n# Heading");
    await placeCaret(view, 0, 0);
    await view.settled();
    // As a click or an arrow key does: the DOM selection moves, its selectionchange comes later.
    document.getSelection()?.collapse(firstTextIn(lineAt(view, 1)), 0);
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 0));
    expect(showingSource(view)).toEqual([false, true]);
  });

  test("when the editor is already settled, it resolves on the next microtask", async () => {
    const view = mountForTest("one");
    await placeCaret(view, 0, 1);
    await view.settled();
    let done = false;
    void view.settled().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(true);
  });

  test.runIf(inChromium)(
    "waits for a composition to end and the composed text to reach the model",
    async () => {
      const view = mountForTest("one");
      await placeCaret(view, 0, 3);
      await view.settled();
      await compose("ㄋㄧˇ");
      const settled = view.settled();
      expect(await settlesWithinAFrame(settled)).toBe(false);
      await commit("你");
      await settled;
      expect(view.text()).toBe("one你");
      expect(view.state().selection).toEqual(caret(0, 4));
      expect(lineTexts(view)).toEqual(["one你"]);
    },
  );
});
