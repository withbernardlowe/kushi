/**
 * What every Menu (docs/design-system.md) shares: its items, and the arrow
 * keys between them where the browser has no focusgroup.
 */
import type { KeyboardEvent } from "react";

/**
 * Whether the browser gives `focusgroup="menu"` its arrow keys. Without it
 * (Firefox, Safari) the menu moves focus itself. The roles are set either
 * way: they are what focusgroup would infer, and tools that compute roles
 * on their own (Playwright, older screen readers) do not know focusgroup.
 */
const nativeFocusgroup = "focusGroup" in HTMLElement.prototype;

/** The menu's items, in order. */
export const itemsIn = (menu: HTMLElement | null): HTMLElement[] =>
  menu === null ? [] : Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]"));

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
