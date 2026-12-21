import { type ReactNode, type ToggleEvent, useId, useRef, useState } from "react";
import { type CommandName, commandTitle, shortcutLabel } from "@kushi/core/core/keyboard/index.ts";
import { platform } from "../../editor/view/index.ts";
import type { CommandActions } from "./commands.ts";
import { itemsIn } from "./menu.ts";
import { MenuList, type MenuListItem } from "./menu-list.tsx";

/** A command as a menu item. */
type CommandItem = MenuListItem & { readonly run?: () => void };

/**
 * A menu button: a button and the Menu it opens (docs/design-system.md),
 * its items commands from the command registry, in groups: each item is the
 * command's title and shortcut, and runs the command's action. A command
 * with no action now is left out, as the command palette leaves it out; one
 * that is off (`OffWithReason`) is listed off, its reason under the items. The menu is
 * a popover the button toggles: it closes on Esc, on a click outside, and
 * once an item is chosen.
 */
export const MenuButton = (props: {
  /** The commands listed, in groups, in this order, where they have an action. */
  readonly commands: readonly (readonly CommandName[])[];
  readonly actions: CommandActions;
  /** The button's class. */
  readonly className: string;
  /** The menu's class, besides `menu`: where it opens, for one. */
  readonly menuClassName?: string;
  /** The button's accessible name, for a button with only an icon. */
  readonly label?: string;
  /** The button's tooltip. */
  readonly title?: string;
  /** What the button shows. */
  readonly children: ReactNode;
}) => {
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

  /** The item for `command`; none when it is not there now. */
  const itemOf = (command: CommandName): CommandItem[] => {
    const action = props.actions[command];
    if (action === undefined) return [];
    return [
      {
        label: commandTitle(command),
        shortcut: shortcutLabel(command, platform()),
        ...(typeof action === "function" ? { run: action } : { off: action.off }),
      },
    ];
  };

  return (
    <>
      <button
        type="button"
        id={triggerId}
        className={props.className}
        aria-label={props.label}
        title={props.title}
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
        {props.children}
      </button>
      <div
        id={menuId}
        ref={menu}
        className={props.menuClassName === undefined ? "menu" : `menu ${props.menuClassName}`}
        popover="auto"
        onToggle={onToggle}
      >
        <MenuList
          groups={props.commands.map((group) => group.flatMap((command) => itemOf(command)))}
          labelledBy={triggerId}
          onChoose={(item) => {
            // The action runs inside the click: opening a folder needs the user's gesture.
            item.run?.();
            menu.current?.hidePopover();
          }}
        />
      </div>
    </>
  );
};
