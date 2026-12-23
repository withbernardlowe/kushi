import { Fragment, useId } from "react";
import { moveFocus } from "./menu.ts";

/** One item of a Menu (docs/design-system.md). Items are verbs. */
export type MenuListItem = {
  readonly label: string;
  /** A key that does the same, shown after the label. */
  readonly shortcut?: string | undefined;
  /** How what it changes stands now (深色: 開 or 關), or the date of a day, said after the label. */
  readonly value?: string;
  /** Why it is off now (offline, say); absent while it can be chosen. */
  readonly off?: string | undefined;
  /** In the danger colour: deleting. */
  readonly danger?: boolean;
};

/**
 * What every Menu shows (docs/design-system.md): its items in groups, a
 * separator between two groups and none for an empty group, and under them
 * why the items that are off are off. An item that is off is still listed
 * and focusable, `aria-disabled`, and choosing it does nothing; each reason
 * is written once, and read out with every item it holds back.
 */
export const MenuList = <Item extends MenuListItem>(
  props: {
    readonly groups: readonly (readonly Item[])[];
    /** An item that is not off was chosen. */
    readonly onChoose: (item: Item) => void;
  } & (
    | {
        /** The menu's accessible name. */
        readonly label: string;
      }
    | {
        /** The id of what names the menu: the button that opens it. */
        readonly labelledBy: string;
      }
  ),
) => {
  const groups = props.groups.filter((group) => group.length > 0);
  const reasons = [...new Set(groups.flatMap((group) => group.flatMap((item) => item.off ?? [])))];
  const idPrefix = useId();
  const reasonId = (reason: string) => `${idPrefix}-${reasons.indexOf(reason)}`;

  const menuItem = (item: Item) => (
    <button
      type="button"
      className="menu-item"
      role="menuitem"
      data-tone={item.danger === true ? "danger" : undefined}
      // Still focusable, so the reason is read out with it.
      aria-disabled={item.off === undefined ? undefined : true}
      aria-describedby={item.off === undefined ? undefined : reasonId(item.off)}
      onClick={() => {
        if (item.off === undefined) props.onChoose(item);
      }}
    >
      {item.label}
      {item.value !== undefined && (
        <>
          {" "}
          <span className="menu-value">{item.value}</span>
        </>
      )}
      {item.shortcut !== undefined && item.shortcut !== "" && (
        <span className="menu-shortcut">{item.shortcut}</span>
      )}
    </button>
  );

  return (
    <>
      <div
        focusgroup="menu nomemory"
        role="menu"
        aria-label={"label" in props ? props.label : undefined}
        aria-labelledby={"labelledBy" in props ? props.labelledBy : undefined}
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
    </>
  );
};
