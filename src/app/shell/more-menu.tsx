import { type KeyboardEvent, type ToggleEvent, useId, useRef, useState } from "react";

/**
 * Whether the browser gives `focusgroup="menu"` its arrow keys. Without it
 * (Firefox, Safari) the menu moves focus itself. The roles are set either
 * way: they are what focusgroup would infer, and tools that compute roles
 * on their own (Playwright, older screen readers) do not know focusgroup.
 */
const nativeFocusgroup = "focusGroup" in HTMLElement.prototype;

/** The menu's items, in order. */
export const itemsIn = (menu: HTMLElement | null): HTMLElement[] =>
  menu === null ? [] : Array.from(menu.querySelectorAll<HTMLElement>("button"));

/** ↑ ↓ Home End between items, where the browser has no focusgroup. */
export const moveFocus = (event: KeyboardEvent<HTMLDivElement>): void => {
  if (nativeFocusgroup) return;
  const items = itemsIn(event.currentTarget);
  const current = items.findIndex((item) => item === document.activeElement);
  const last = items.length - 1;
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? last
        : event.key === "ArrowDown"
          ? current === last
            ? 0
            : current + 1
          : event.key === "ArrowUp"
            ? current <= 0
              ? last
              : current - 1
            : undefined;
  if (next === undefined) return;
  event.preventDefault();
  items[next]?.focus();
};

/**
 * The top bar's ⋯ menu (Menu in docs/design-system.md). For now only
 * 開啟其他目錄. A popover the button toggles: it closes on Esc, on a click
 * outside, and once an item is chosen.
 */
export const MoreMenu = (props: { readonly onOpenOther: () => void }) => {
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
            onClick={choose(props.onOpenOther)}
          >
            開啟其他目錄
          </button>
        </div>
      </div>
    </>
  );
};

/** ⋯: three dots, 16px, in the text colour (Icons in docs/design-system.md). */
const MoreIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <circle cx="3.5" cy="8" r="1.25" />
    <circle cx="8" cy="8" r="1.25" />
    <circle cx="12.5" cy="8" r="1.25" />
  </svg>
);
