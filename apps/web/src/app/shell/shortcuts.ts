import { useEffect } from "react";
import type { CommandName } from "@kushi/core/core/keyboard/index.ts";
import { isShortcut } from "../../editor/view/index.ts";

/**
 * Runs `run` on the shortcut of a global command, wherever the focus is:
 * the sidebar's ⌘⇧\ or Ctrl+Shift+\, the quick switcher's ⌘O or Ctrl+O.
 */
export const useGlobalShortcut = (command: CommandName, run: () => void): void => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isShortcut(command, event)) return;
      event.preventDefault();
      run();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [command, run]);
};
