import { describe, expect, test } from "vitest";
import { type KeyPress, matches } from "./index.ts";

/** A key press with no modifier held and no composition in progress. */
const press = (fields: Partial<KeyPress>): KeyPress => ({
  key: "",
  code: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  keyCode: 0,
  ...fields,
});

describe("matches", () => {
  test("toggles the sidebar on ⌘⇧\\ on Apple platforms and Ctrl+Shift+\\ elsewhere", () => {
    const apple = press({ key: "|", code: "Backslash", metaKey: true, shiftKey: true });
    const other = press({ key: "|", code: "Backslash", ctrlKey: true, shiftKey: true });
    expect(matches("toggleSidebar", apple, "apple")).toBe(true);
    expect(matches("toggleSidebar", other, "other")).toBe(true);
    expect(matches("toggleSidebar", other, "apple")).toBe(false);
    expect(matches("toggleSidebar", apple, "other")).toBe(false);
  });

  test("needs exactly the modifiers of the shortcut", () => {
    const withAlt = press({ code: "Backslash", ctrlKey: true, shiftKey: true, altKey: true });
    const withoutShift = press({ key: "\\", code: "Backslash", ctrlKey: true });
    const withBoth = press({ code: "Backslash", ctrlKey: true, metaKey: true, shiftKey: true });
    expect(matches("toggleSidebar", withAlt, "other")).toBe(false);
    expect(matches("toggleSidebar", withoutShift, "other")).toBe(false);
    expect(matches("toggleSidebar", withBoth, "other")).toBe(false);
  });

  test("matches letters by key, whatever their case or place", () => {
    // Dvorak puts Z where QWERTY has slash.
    const dvorakUndo = press({ key: "z", code: "Slash", ctrlKey: true });
    const redo = press({ key: "Z", code: "KeyZ", metaKey: true, shiftKey: true });
    expect(matches("undo", dvorakUndo, "other")).toBe(true);
    expect(matches("redo", redo, "apple")).toBe(true);
    expect(matches("undo", redo, "apple")).toBe(false);
  });

  test("redoes on Ctrl+Y only off Apple platforms", () => {
    expect(matches("redo", press({ key: "y", ctrlKey: true }), "other")).toBe(true);
    expect(matches("redo", press({ key: "y", metaKey: true }), "apple")).toBe(false);
  });

  test("matches no shortcut during an IME composition", () => {
    const composing = press({ key: "z", ctrlKey: true, isComposing: true });
    const swallowed = press({ key: "Process", ctrlKey: true, keyCode: 229 });
    expect(matches("undo", composing, "other")).toBe(false);
    expect(matches("undo", { ...swallowed, key: "z" }, "other")).toBe(false);
  });

  test("renames an entry on F2 with no modifier", () => {
    expect(matches("renameEntry", press({ key: "F2", code: "F2" }), "apple")).toBe(true);
    expect(matches("renameEntry", press({ key: "F2", code: "F2", shiftKey: true }), "apple")).toBe(
      false,
    );
  });

  test("deletes an entry on Delete, and on ⌘⌫ on Apple platforms", () => {
    const remove = press({ key: "Delete", code: "Delete" });
    const commandBackspace = press({ key: "Backspace", code: "Backspace", metaKey: true });
    expect(matches("deleteEntry", remove, "other")).toBe(true);
    expect(matches("deleteEntry", commandBackspace, "apple")).toBe(true);
    expect(matches("deleteEntry", press({ key: "Backspace", code: "Backspace" }), "apple")).toBe(
      false,
    );
    expect(matches("deleteEntry", remove, "apple")).toBe(false);
  });
});
