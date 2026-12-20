import { type ToggleEvent, useId, useRef, useState } from "react";
import { shortcutLabel } from "@kushi/core/core/keyboard/index.ts";
import { platform } from "../../editor/view/index.ts";
import { itemsIn, moveFocus } from "./menu.ts";

/**
 * The top bar's ⋯ menu (Menu in docs/design-system.md): 快速切換… with its
 * shortcut, 離線存取… and 活動紀錄 for a vault on a server, and 切換筆記庫…. A popover
 * the button toggles: it closes on Esc, on a click outside, and once an
 * item is chosen.
 */
export const MoreMenu = (props: {
  /** Opens the quick switcher. */
  readonly onQuickSwitcher: () => void;
  /** Opens 離線存取…, where the vault is on a server. */
  readonly onOfflineAccess?: () => void;
  /** Opens the activity log, where the vault has one (on a server). */
  readonly onActivity?: () => void;
  /** Shows the vault list. */
  readonly onSwitchVault: () => void;
}) => {
  const { onOfflineAccess, onActivity } = props;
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
          {onOfflineAccess !== undefined && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={choose(onOfflineAccess)}
            >
              離線存取…
            </button>
          )}
          {onActivity !== undefined && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={choose(onActivity)}
            >
              活動紀錄
            </button>
          )}
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={choose(props.onSwitchVault)}
          >
            切換筆記庫…
          </button>
        </div>
      </div>
    </>
  );
};

/** ⋯: three dots, 16px, in the text colour (Icons in docs/design-system.md). */
export const MoreIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <circle cx="3.5" cy="8" r="1.25" />
    <circle cx="8" cy="8" r="1.25" />
    <circle cx="12.5" cy="8" r="1.25" />
  </svg>
);
