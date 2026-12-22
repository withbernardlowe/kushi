import { describe, expect, test } from "vitest";
import { shortcutLabel } from "./index.ts";

describe("how a shortcut is shown in a menu", () => {
  test("on Apple platforms, in symbols", () => {
    expect(shortcutLabel("quickSwitcher", "apple")).toBe("⌘O");
    expect(shortcutLabel("toggleSidebar", "apple")).toBe("⌘⇧\\");
    expect(shortcutLabel("showShortcuts", "apple")).toBe("⌘/");
    expect(shortcutLabel("commandPalette", "apple")).toBe("⌘P");
    expect(shortcutLabel("deleteEntry", "apple")).toBe("⌘⌫");
  });

  test("elsewhere, in words joined by +", () => {
    expect(shortcutLabel("quickSwitcher", "other")).toBe("Ctrl+O");
    expect(shortcutLabel("toggleSidebar", "other")).toBe("Ctrl+Shift+\\");
    expect(shortcutLabel("renameEntry", "other")).toBe("F2");
    expect(shortcutLabel("deleteEntry", "other")).toBe("Delete");
  });

  test("a shortcut with more than one binding is shown by its first", () => {
    expect(shortcutLabel("redo", "other")).toBe("Ctrl+Shift+Z");
  });

  test("a command with no shortcut shows none", () => {
    expect(shortcutLabel("print", "apple")).toBe("");
    expect(shortcutLabel("print", "other")).toBe("");
  });
});
