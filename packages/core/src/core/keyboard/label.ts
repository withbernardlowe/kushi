import { chordOf } from "./matching.ts";
import { type CommandName, shortcutOf } from "./commands.ts";
import type { Platform } from "./shortcuts.ts";

/** How a key not a letter is written, by its code; any other code is written as it is (F2). */
const codeLabels: Readonly<Record<string, string>> = {
  Backslash: "\\",
  // Only bound on Apple platforms, whose keycap and menus show ⌫.
  Backspace: "⌫",
  Slash: "/",
  Space: "Space",
};

/**
 * A shortcut as a menu or a tooltip shows it (Display in
 * docs/keyboard-shortcuts.md), by its first binding: on Apple platforms in
 * symbols, the command key first as the docs write it (⌘⇧\), elsewhere in
 * words joined by + (Ctrl+Shift+\).
 */
export const shortcutLabel = (command: CommandName, platform: Platform): string => {
  const [binding] = shortcutOf(command)?.keys[platform] ?? [];
  if (binding === undefined) return "";
  const chord = chordOf(binding, platform);
  const key =
    chord.target.key === undefined
      ? (codeLabels[chord.target.code] ?? chord.target.code)
      : chord.target.key.toUpperCase();
  if (platform === "apple") {
    const held = [
      chord.metaKey ? "⌘" : "",
      chord.ctrlKey ? "⌃" : "",
      chord.altKey ? "⌥" : "",
      chord.shiftKey ? "⇧" : "",
    ];
    return `${held.join("")}${key}`;
  }
  const held = [
    chord.ctrlKey ? "Ctrl" : undefined,
    chord.altKey ? "Alt" : undefined,
    chord.shiftKey ? "Shift" : undefined,
  ].filter((word) => word !== undefined);
  return [...held, key].join("+");
};
