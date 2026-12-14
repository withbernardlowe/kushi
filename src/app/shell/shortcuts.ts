import { useEffect } from "react";
import { isCompositionEvent } from "../../editor/view/index.ts";

/** Whether the app runs on an Apple platform, where Cmd takes the role of Ctrl. */
const isApple = (): boolean => /Mac|iPhone|iPad/.test(navigator.userAgent);

/**
 * ⌘⇧\ on macOS, Ctrl+Shift+\ elsewhere, with no other modifier. The key is
 * matched by its place, as Shift turns its character into "|"; without Shift
 * it is 1Password's fill shortcut (docs/keyboard-shortcuts.md).
 */
const isSidebarShortcut = (event: KeyboardEvent): boolean => {
  const command = isApple() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return command && !event.altKey && event.shiftKey && event.code === "Backslash";
};

/** Opens or closes the sidebar on ⌘⇧\ or Ctrl+Shift+\, wherever the focus is. */
export const useSidebarShortcut = (toggle: () => void): void => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A key of an IME composition is the IME's: shortcuts wait until it ends.
      if (isCompositionEvent(event) || !isSidebarShortcut(event)) return;
      event.preventDefault();
      toggle();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [toggle]);
};
