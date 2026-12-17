import { type ToggleEvent, useId, useRef, useState } from "react";
import { shortcutLabel } from "@kushi/core/core/keyboard/index.ts";
import { platform } from "../../editor/view/index.ts";
import { itemsIn, moveFocus } from "./menu.ts";

/**
 * The top bar's ⋯ menu (Menu in docs/design-system.md): 快速切換… with its
 * shortcut, 離線也能打開全部筆記 for a vault on a server, and 開啟其他目錄. A
 * popover the button toggles: it closes on Esc, on a click outside, and
 * once an item is chosen.
 */
export const MoreMenu = (props: {
  readonly onOpenOther: () => void;
  /** Opens the quick switcher. */
  readonly onQuickSwitcher: () => void;
  /** 離線也能打開全部筆記, where the vault is on a server: whether it is on, and turning it. */
  readonly offlineAll?: { readonly on: boolean; readonly set: (on: boolean) => void };
}) => {
  const { offlineAll } = props;
  const triggerId = useId();
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // A click opens the menu with focus on the button; Enter, Space or ↓ go into it.
  const byPointer = useRef(false);

  const onToggle = (event: ToggleEvent<HTMLDivElement>) => {
    const opened = event.newState === "open";
    setOpen(opened);
    if (opened && !byPointer.current) itemsIn(menu.current)[0]?.focus();
    byPointer.current = false;
  };

  const choose = (action: () => void) => () => {
    // The action runs inside the click: opening a folder needs the user's gesture.
    action();
    menu.current?.hidePopover();
  };

  return (
    <>
      <button
        type="button"
        id={triggerId}
        className="top-bar-button"
        aria-label="更多"
        aria-haspopup="menu"
        aria-expanded={open}
        commandfor={menuId}
        command="toggle-popover"
        onPointerDown={() => {
          byPointer.current = true;
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          if (open) itemsIn(menu.current)[0]?.focus();
          else menu.current?.showPopover({ source: event.currentTarget });
        }}
      >
        <MoreIcon />
      </button>
      <div id={menuId} ref={menu} className="menu" popover="auto" onToggle={onToggle}>
        <div
          focusgroup="menu nomemory"
          role="menu"
          aria-labelledby={triggerId}
          onKeyDown={moveFocus}
        >
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={choose(props.onQuickSwitcher)}
          >
            快速切換…
            <span className="menu-shortcut">{shortcutLabel("quickSwitcher", platform())}</span>
          </button>
          {offlineAll !== undefined && (
            <button
              type="button"
              className="menu-item"
              role="menuitemcheckbox"
              aria-checked={offlineAll.on}
              onClick={() => {
                offlineAll.set(!offlineAll.on);
                // The check mark changes before the menu goes.
                setTimeout(() => menu.current?.hidePopover(), CHECKED_SHOWN_MS);
              }}
            >
              離線也能打開全部筆記
              <span className="menu-check" aria-hidden="true">
                ✓
              </span>
            </button>
          )}
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={choose(props.onOpenOther)}
          >
            開啟其他目錄
          </button>
        </div>
      </div>
    </>
  );
};

/** How long a checked item shows its new state before the menu closes. */
const CHECKED_SHOWN_MS = 300;

/** ⋯: three dots, 16px, in the text colour (Icons in docs/design-system.md). */
const MoreIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <circle cx="3.5" cy="8" r="1.25" />
    <circle cx="8" cy="8" r="1.25" />
    <circle cx="12.5" cy="8" r="1.25" />
  </svg>
);
