import {
  type KeyboardEvent,
  type MouseEvent,
  type ToggleEvent,
  useCallback,
  useId,
  useRef,
  useState,
} from "react";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { itemsIn } from "./menu.ts";

/**
 * How a button opens a Menu (docs/design-system.md), the same for every
 * menu button: spread `buttonProps` on the button and `menuProps` on the
 * popover that holds the menu's items. A click opens the menu with the
 * focus left on the button; Enter, Space or ↓ go into it, onto its first
 * item. An input method's keys do nothing.
 */
export const useMenuButton = (
  options: {
    /** Whether the menu may open now; it may when left out. */
    readonly canOpen?: boolean;
  } = {},
) => {
  const { canOpen = true } = options;
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const byPointer = useRef(false);
  const close = useCallback(() => menu.current?.hidePopover(), []);
  // Taken away while open, as when the window narrows to the phone layout, it tells of no toggle.
  const menuRef = useCallback((element: HTMLDivElement | null) => {
    menu.current = element;
    if (element === null) setOpen(false);
  }, []);
  const focusFirst = () => itemsIn(menu.current)[0]?.focus();

  return {
    /** Whether the menu is open: true by the time it is on screen, false only once it is closed. */
    open,
    /** Closes the menu; the focus in it goes back to the button. */
    close,
    buttonProps: {
      "aria-haspopup": "menu",
      "aria-expanded": open,
      commandfor: menuId,
      command: "toggle-popover",
      onClick: (event: MouseEvent<HTMLButtonElement>) => {
        // A click made by a key counts no presses.
        byPointer.current = event.detail > 0;
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        const composing = isCompositionEvent(event.nativeEvent);
        if (event.key !== "ArrowDown" && !composing) return;
        // Handled, the browser does not make a click of an input method's Enter or Space.
        event.preventDefault();
        if (composing) return;
        byPointer.current = false;
        if (open) focusFirst();
        else menu.current?.showPopover({ source: event.currentTarget });
      },
    },
    menuProps: {
      id: menuId,
      ref: menuRef,
      popover: "auto",
      // Items drawn only while open are there by the time the menu is on
      // screen, and taken away only once it is closed, for the focus in it
      // to go back to the button.
      onBeforeToggle: (event: ToggleEvent<HTMLDivElement>) => {
        if (event.newState !== "open") return;
        if (canOpen) setOpen(true);
        else event.preventDefault();
      },
      onToggle: (event: ToggleEvent<HTMLDivElement>) => {
        if (event.newState === "closed") setOpen(false);
        else if (!byPointer.current) focusFirst();
      },
    },
  } as const;
};
