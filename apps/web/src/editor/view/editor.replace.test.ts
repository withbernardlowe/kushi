import { afterEach, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { caret } from "@kushi/core/editor/core/index.ts";
import { inChromium, mountForTest as mount, placeCaret, unmountAll } from "./testing.ts";

afterEach(unmountAll);

const undoKeys = "{ControlOrMeta>}z{/ControlOrMeta}";

/** Renames the link to 想法 on line 0, where it is in `見 [[想法]]`. */
const renameLink = () => [{ line: 0, from: 4, to: 6, text: "新的靈感" }];

describe("replacing text from outside the editor", () => {
  test("is one undo step of its own, apart from the typing before it", async () => {
    const view = mount("見 [[想法]]。");
    await placeCaret(view, 0, 0);
    await userEvent.keyboard("新");
    await view.settled();
    view.replace(() => [{ line: 0, from: 5, to: 7, text: "新的靈感" }]);
    expect(view.text()).toBe("新見 [[新的靈感]]。");
    await userEvent.keyboard(undoKeys);
    await view.settled();
    expect(view.text()).toBe("新見 [[想法]]。");
    await userEvent.keyboard(undoKeys);
    await view.settled();
    expect(view.text()).toBe("見 [[想法]]。");
  });

  test("moves the caret after the replaced range, and typing goes on there", async () => {
    const view = mount("見 [[想法]]。");
    await placeCaret(view, 0, 9);
    view.replace(renameLink);
    expect(view.state().selection).toEqual(caret(0, 11));
    await userEvent.keyboard("！");
    await view.settled();
    expect(view.text()).toBe("見 [[新的靈感]]。！");
  });

  test("tells the text listeners", () => {
    const view = mount("見 [[想法]]");
    let changes = 0;
    view.onTextChange(() => {
      changes += 1;
    });
    view.replace(renameLink);
    expect(changes).toBe(1);
  });

  test.runIf(inChromium)("waits for a composition to end, then replaces in its text", async () => {
    const view = mount("見 [[想法]]");
    await placeCaret(view, 0, 0);
    await cdp().send("Input.imeSetComposition", { text: "ㄒ", selectionStart: 1, selectionEnd: 1 });
    view.replace((text) => [
      { line: 0, from: text.indexOf("想法"), to: text.indexOf("想法") + 2, text: "新的靈感" },
    ]);
    expect(view.text()).toBe("見 [[想法]]");
    await cdp().send("Input.insertText", { text: "新" });
    await view.settled();
    expect(view.text()).toBe("新見 [[新的靈感]]");
  });
});
