import { Fragment, useEffect, useId, useRef } from "react";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import { itemsIn, moveFocus } from "../shell/menu.ts";

/** What a file tree menu acts on: a row's folder or file, or the root, from the blank space. */
export type MenuTarget =
  | { readonly kind: "folder"; readonly path: NotePath }
  | { readonly kind: "file"; readonly path: NotePath }
  | { readonly kind: "root" };

/** Where a menu opens: for what, and at which point of the viewport. */
export type MenuAt = {
  readonly target: MenuTarget;
  readonly x: number;
  readonly y: number;
};

/** One item of the menu. Items are verbs. */
export type MenuItem = {
  readonly label: string;
  /** A key that does the same, shown after the label. */
  readonly shortcut?: string;
  /** Why it is off now (offline, say); absent while it can be chosen. */
  readonly off?: string | undefined;
  /** In the danger colour: deleting. */
  readonly danger?: boolean;
  /**
   * Whether focus goes back to the tree once it is chosen: it opens nothing
   * here (a page in another tab). Otherwise focus goes to what it opens.
   */
  readonly refocus?: boolean;
  readonly choose: () => void;
};

/** Items set apart from the other groups by a separator. */
export type MenuGroup = readonly MenuItem[];

/** The label of the menu, after what it acts on. */
const menuLabel = (target: MenuTarget | undefined): string =>
  target?.kind === "folder" ? "目錄" : target?.kind === "file" ? "檔案" : "目錄樹";

/**
 * The menu of the file tree (右鍵選單; Menu in docs/design-system.md), of
 * a row or of the blank space, opened at the pointer, or under the row from
 * the keyboard. Its items come in groups, a separator between two groups
 * and none for an empty group. Focus goes to its first item; Esc or a click
 * outside closes it, focus going back to the tree. An item that is off is
 * still listed and focusable, its reason written once at the bottom.
 */
export const EntryMenu = (props: {
  readonly at: MenuAt | undefined;
  readonly groups: readonly MenuGroup[];
  readonly onClose: (target: MenuTarget) => void;
}) => {
  const { at, onClose } = props;
  const groups = props.groups.filter((group) => group.length > 0);
  const reasons = [...new Set(groups.flatMap((group) => group.flatMap((item) => item.off ?? [])))];
  const idPrefix = useId();
  const reasonId = (reason: string) => `${idPrefix}-${reasons.indexOf(reason)}`;
  const menu = useRef<HTMLDivElement>(null);
  // Choosing an item sends focus to what it opens, not back to the tree.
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

  const menuItem = (item: MenuItem) => (
    <button
      type="button"
      className="menu-item"
      role="menuitem"
      data-tone={item.danger === true ? "danger" : undefined}
      // Still focusable, so the reason is read out with it.
      aria-disabled={item.off === undefined ? undefined : true}
      aria-describedby={item.off === undefined ? undefined : reasonId(item.off)}
      onClick={() => {
        if (at === undefined || item.off !== undefined) return;
        chosen.current = item.refocus !== true;
        menu.current?.hidePopover();
        item.choose();
      }}
    >
      {item.label}
      {item.shortcut !== undefined && <span className="menu-shortcut">{item.shortcut}</span>}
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
        onClose(at.target);
      }}
    >
      <div
        focusgroup="menu nomemory"
        role="menu"
        aria-label={menuLabel(at?.target)}
        onKeyDown={moveFocus}
      >
        {groups.map((group, index) => (
          // Groups have no identity of their own; their place is fixed.
          <Fragment key={index}>
            {index > 0 && <hr className="menu-separator" aria-hidden="true" />}
            {group.map((item) => (
              <Fragment key={item.label}>{menuItem(item)}</Fragment>
            ))}
          </Fragment>
        ))}
      </div>
      {reasons.map((reason) => (
        <p key={reason} id={reasonId(reason)} className="menu-note">
          {reason}
        </p>
      ))}
    </div>
  );
};
