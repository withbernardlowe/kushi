import { type ReactNode, useEffect, useId, useRef } from "react";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import { itemsIn, moveFocus } from "../shell/menu.ts";
import { type NewKeyPage, OFFLINE_NEW_KEY, OFFLINE_RENAME } from "./remote-status.ts";

/** Where a row's menu opens: for which entry, and at which point of the viewport. */
export type MenuAt = {
  readonly path: NotePath;
  /** Whether the entry is a folder, which the menu is named after. */
  readonly folder: boolean;
  readonly x: number;
  readonly y: number;
};

/**
 * The menu of a file tree row (右鍵選單; Menu in docs/design-system.md),
 * opened at the pointer, or under the row from the keyboard: 改名 and
 * 搬移到…. Focus goes to its first item; Esc or a click outside closes it,
 * focus going back to the row. Offline on a remote vault both are off, the
 * menu saying why (離線時無法改名).
 *
 * On a Kushi server a last item, set apart, opens the account page in a new
 * tab with the form for a new integration key filled in for the entry; it
 * is off while the server cannot be reached (離線時無法建立整合金鑰).
 */
export const EntryMenu = (props: {
  readonly at: MenuAt | undefined;
  readonly onRename: (path: NotePath) => void;
  readonly onMove: (path: NotePath) => void;
  readonly onClose: (path: NotePath) => void;
  /** Renaming and moving wait for the connection. */
  readonly offline?: boolean;
  /** Where the vault makes integration keys; absent when it makes none. */
  readonly newKey?: NewKeyPage | undefined;
}) => {
  const { at, onClose, newKey } = props;
  const offline = props.offline === true;
  const reasonId = useId();
  const newKeyReasonId = useId();
  const menu = useRef<HTMLDivElement>(null);
  // Choosing an item sends focus to what it opens, not back to the row.
  const chosen = useRef(false);

  useEffect(() => {
    const element = menu.current;
    if (at === undefined || element === null) return;
    chosen.current = false;
    element.showPopover();
    // Kept inside the viewport, as the pointer may be near its edge.
    const { width, height } = element.getBoundingClientRect();
    element.style.left = `${Math.max(0, Math.min(at.x, innerWidth - width))}px`;
    element.style.top = `${Math.max(0, Math.min(at.y, innerHeight - height))}px`;
    itemsIn(element)[0]?.focus();
  }, [at]);

  /** An item that closes the menu and does `onChoose` for its entry; offline it does nothing. */
  const menuItem = (onChoose: (path: NotePath) => void, content: ReactNode) => (
    <button
      type="button"
      className="menu-item"
      role="menuitem"
      // Still focusable, so the reason is read out with it.
      aria-disabled={offline ? true : undefined}
      aria-describedby={offline ? reasonId : undefined}
      onClick={() => {
        if (at === undefined || offline) return;
        chosen.current = true;
        menu.current?.hidePopover();
        onChoose(at.path);
      }}
    >
      {content}
    </button>
  );

  return (
    <div
      ref={menu}
      className="menu entry-menu"
      popover="auto"
      onToggle={(event) => {
        if (event.newState !== "closed" || at === undefined) return;
        if (chosen.current) return;
        onClose(at.path);
      }}
    >
      <div
        focusgroup="menu nomemory"
        role="menu"
        aria-label={at?.folder === true ? "目錄" : "檔案"}
        onKeyDown={moveFocus}
      >
        {menuItem(
          props.onRename,
          <>
            改名
            <span className="menu-shortcut">F2</span>
          </>,
        )}
        {menuItem(props.onMove, "搬移到…")}
        {newKey !== undefined && (
          <>
            <hr className="menu-separator" aria-hidden="true" />
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              aria-disabled={newKey.offline ? true : undefined}
              aria-describedby={newKey.offline ? newKeyReasonId : undefined}
              onClick={() => {
                if (at === undefined || newKey.offline) return;
                // Focus goes back to the row, as the page opens in another tab.
                menu.current?.hidePopover();
                window.open(newKey.address(at.path, at.folder), "_blank", "noopener,noreferrer");
              }}
            >
              {at?.folder === true ? "為這個目錄建立整合金鑰…" : "為這個檔案建立整合金鑰…"}
            </button>
          </>
        )}
      </div>
      {offline && (
        <p id={reasonId} className="menu-note">
          {OFFLINE_RENAME}
        </p>
      )}
      {newKey?.offline === true && (
        <p id={newKeyReasonId} className="menu-note">
          {OFFLINE_NEW_KEY}
        </p>
      )}
    </div>
  );
};
