import { afterEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import type { EditorView } from "./editor.ts";
import { logMismatches } from "./snapshot.ts";
import { lineAt, mountForTest, placeCaret, unmountAll } from "./testing.ts";

afterEach(() => {
  vi.restoreAllMocks();
});
afterEach(unmountAll);

const NOTE = "第一行\n第二行\n第三行";

/**
 * Breaks `line` on screen each time the text changes, right after the
 * editor has redrawn it, the way a bug in drawing would.
 */
const breakAfterEachChange = (view: EditorView, line: number) => {
  view.onTextChange(() => {
    lineAt(view, line).dataset["kind"] = "quote";
  });
};

describe("the check after each input", () => {
  test("logs a mismatch on a line the input changed", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = mountForTest(NOTE, { checkAfterInput: logMismatches });
    await placeCaret(view, 2, 3);
    breakAfterEachChange(view, 2);
    await userEvent.keyboard("x");
    // Once for the key, and again when the selection moves on the still broken line.
    expect(error).toHaveBeenCalledWith(expect.stringContaining("line 2: kind"));
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("leaves a line the input did not change to the end-of-test check", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = mountForTest(NOTE, { checkAfterInput: logMismatches });
    await placeCaret(view, 2, 3);
    breakAfterEachChange(view, 0);
    await userEvent.keyboard("x");
    expect(error).not.toHaveBeenCalled();
    await expect(unmountAll()).rejects.toThrow(/line 0: kind/);
  });

  test("logs nothing while the screen agrees with the model", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = mountForTest("# 標題\n\n看 **粗** 字", { checkAfterInput: logMismatches });
    await placeCaret(view, 2, 0);
    await userEvent.keyboard(
      "ab{Enter}- c{ArrowUp}{ArrowUp}{Backspace}{ControlOrMeta>}z{/ControlOrMeta}",
    );
    await view.settled();
    expect(error).not.toHaveBeenCalled();
  });

  test("does not run without the option", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = mountForTest(NOTE);
    await placeCaret(view, 2, 3);
    breakAfterEachChange(view, 2);
    await userEvent.keyboard("x");
    expect(error).not.toHaveBeenCalled();
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });
});
