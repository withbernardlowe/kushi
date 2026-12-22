import { type ReactNode, type RefObject, useId, useRef, useState } from "react";
import { type CommandName, commandTitle, shortcutLabel } from "@kushi/core/core/keyboard/index.ts";
import { platform } from "../../editor/view/index.ts";
import { BottomSheet } from "./bottom-sheet.tsx";
import type { CommandActions } from "./commands.ts";
import { MenuList, type MenuListItem } from "./menu-list.tsx";
import { usePhoneLayout } from "./phone-layout.ts";
import { useMenuButton } from "./use-menu-button.ts";

/** A menu item and what it does: a command, or another action. */
type ActionItem = MenuListItem & { readonly run?: () => void };

/**
 * A menu button: a button and the Menu it opens (docs/design-system.md),
 * its items commands from the command registry, in groups: each item is the
 * command's title and shortcut, and runs the command's action. A command
 * with no action now is left out, as the command palette leaves it out; one
 * that is off (`OffWithReason`) is listed off, its reason under the items. The menu is
 * a popover the button toggles: it closes on Esc, on a click outside, and
 * once an item is chosen. With a `sheetTitle`, the phone layout has the same
 * items in a Bottom Sheet instead.
 */
export const MenuButton = (props: {
  /** The commands listed, in groups, in this order, where they have an action. */
  readonly commands: readonly (readonly CommandName[])[];
  readonly actions: CommandActions;
  /** Items that are no commands, in a group of their own after the commands. */
  readonly more?: readonly ActionItem[];
  /** The button, for who opens something else from an item: the focus goes back to it. */
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
  /** The button's class. */
  readonly className: string;
  /** The menu's class, besides `menu`: where it opens, for one. */
  readonly menuClassName?: string;
  /** The button's accessible name, for a button with only an icon. */
  readonly label?: string;
  /** The button's tooltip. */
  readonly title?: string;
  /** What the items act on, the note's name, say: the line at the top of the Bottom Sheet. */
  readonly sheetTitle?: string;
  /** What the button shows. */
  readonly children: ReactNode;
}) => {
  const triggerId = useId();
  const { close, buttonProps, menuProps } = useMenuButton();
  const phone = usePhoneLayout();
  const inSheet = phone && props.sheetTitle !== undefined;
  const ownRef = useRef<HTMLButtonElement>(null);
  const button = props.buttonRef ?? ownRef;
  const [sheetOpen, setSheetOpen] = useState(false);
  // Out of the phone layout with the sheet open: it is gone, and stays gone when back.
  if (sheetOpen && !inSheet) setSheetOpen(false);

  /** The item for `command`; none when it is not there now. */
  const itemOf = (command: CommandName): ActionItem[] => {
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

  const groups = [
    ...props.commands.map((group) => group.flatMap((command) => itemOf(command))),
    props.more ?? [],
  ];
  return (
    <>
      <button
        ref={button}
        type="button"
        id={triggerId}
        className={props.className}
        aria-label={props.label}
        title={props.title}
        {...(inSheet
          ? {
              "aria-haspopup": "dialog",
              "aria-expanded": sheetOpen,
              onClick: () => setSheetOpen(true),
            }
          : buttonProps)}
      >
        {props.children}
      </button>
      {inSheet ? (
        sheetOpen && (
          <BottomSheet
            label={props.label ?? props.sheetTitle}
            title={props.sheetTitle}
            opener={button}
            onClose={() => setSheetOpen(false)}
          >
            {(closeSheet) => (
              <MenuList
                groups={groups}
                labelledBy={triggerId}
                onChoose={(item) => {
                  closeSheet();
                  item.run?.();
                }}
              />
            )}
          </BottomSheet>
        )
      ) : (
        <div
          {...menuProps}
          className={props.menuClassName === undefined ? "menu" : `menu ${props.menuClassName}`}
        >
          <MenuList
            groups={groups}
            labelledBy={triggerId}
            onChoose={(item) => {
              // The action runs inside the click: opening a folder needs the user's gesture.
              item.run?.();
              close();
            }}
          />
        </div>
      )}
    </>
  );
};
