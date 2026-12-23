import { type ReactNode, type RefObject, useId } from "react";
import { type CommandName, commandTitle, shortcutLabel } from "@kushi/core/core/keyboard/index.ts";
import { platform } from "../../editor/view/index.ts";
import { BottomSheet } from "./bottom-sheet.tsx";
import type { CommandActions } from "./commands.ts";
import { MenuList, type MenuListItem } from "./menu-list.tsx";
import { useMenuButton } from "./use-menu-button.ts";
import { useSheetButton } from "./use-sheet-button.ts";

/** A menu item and what it does: a command, or another action. */
export type ActionItem = MenuListItem & { readonly run?: () => void };

/** What every menu button is given, whatever its items are. */
type MenuButtonLook = {
  /** The button, for who opens something else from an item: the focus goes back to it. */
  readonly buttonRef?: RefObject<HTMLButtonElement | null> | undefined;
  /** The button's class. */
  readonly className: string;
  /** The menu's class, besides `menu`: where it opens, for one. */
  readonly menuClassName?: string | undefined;
  /** The button's accessible name, for a button with only an icon. */
  readonly label?: string | undefined;
  /** The button's tooltip. */
  readonly title?: string | undefined;
  /** The Bottom Sheet's accessible name. */
  readonly sheetLabel: string;
  /** What the items act on, the note's name, say: the line at the top of the Bottom Sheet. */
  readonly sheetTitle?: string | undefined;
  /** What the button shows. */
  readonly children: ReactNode;
};

/**
 * A button and the Menu it opens (docs/design-system.md), with the items in
 * `groups`. The menu is a popover the button toggles: it closes on Esc, on a
 * click outside, and once an item is chosen. The phone layout has the same
 * items in a Bottom Sheet instead.
 */
export const ItemsMenuButton = (
  props: MenuButtonLook & { readonly groups: readonly (readonly ActionItem[])[] },
) => {
  const triggerId = useId();
  const { close, buttonProps, menuProps } = useMenuButton();
  const { inSheet, sheetOpen, button, sheetButtonProps, sheetProps } = useSheetButton(
    props.buttonRef,
  );
  const items = (onChoose: (item: ActionItem) => void) => (
    <MenuList groups={props.groups} labelledBy={triggerId} onChoose={onChoose} />
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        id={triggerId}
        className={props.className}
        aria-label={props.label}
        title={props.title}
        {...(inSheet ? sheetButtonProps : buttonProps)}
      >
        {props.children}
      </button>
      {inSheet ? (
        sheetOpen && (
          <BottomSheet {...sheetProps} label={props.sheetLabel} title={props.sheetTitle}>
            {(closeSheet) =>
              items((item) => {
                closeSheet();
                item.run?.();
              })
            }
          </BottomSheet>
        )
      ) : (
        <div
          {...menuProps}
          className={props.menuClassName === undefined ? "menu" : `menu ${props.menuClassName}`}
        >
          {items((item) => {
            // The action runs inside the click: opening a folder needs the user's gesture.
            item.run?.();
            close();
          })}
        </div>
      )}
    </>
  );
};

/**
 * A menu button (`ItemsMenuButton`) whose items are commands from the command
 * registry, in groups: each item is the command's title and shortcut, and
 * runs the command's action. A command with no action now is left out, as the
 * command palette leaves it out; one that is off (`OffWithReason`) is listed
 * off, its reason under the items.
 */
export const MenuButton = (
  props: MenuButtonLook & {
    /** The commands listed, in groups, in this order, where they have an action. */
    readonly commands: readonly (readonly CommandName[])[];
    readonly actions: CommandActions;
    /** How what a command changes stands now, said after its title (深色: 開 or 關). */
    readonly values?: { readonly [Command in CommandName]?: string };
  },
) => {
  const { commands, actions, values = {}, ...look } = props;

  /** The item for `command`; none when it is not there now. */
  const itemOf = (command: CommandName): ActionItem[] => {
    const action = actions[command];
    if (action === undefined) return [];
    const value = values[command];
    return [
      {
        label: commandTitle(command),
        ...(value === undefined ? {} : { value }),
        shortcut: shortcutLabel(command, platform()),
        ...(typeof action === "function" ? { run: action } : { off: action.off }),
      },
    ];
  };

  const groups = commands.map((group) => group.flatMap((command) => itemOf(command)));
  return <ItemsMenuButton {...look} groups={groups} />;
};
