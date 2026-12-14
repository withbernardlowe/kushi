import { useEffect } from "react";
import { isShortcut } from "../../editor/view/index.ts";

/** Opens or closes the sidebar on its shortcut, ⌘⇧\ or Ctrl+Shift+\, wherever the focus is. */
export const useSidebarShortcut = (toggle: () => void): void => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isShortcut("toggleSidebar", event)) return;
      event.preventDefault();
      toggle();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [toggle]);
};
