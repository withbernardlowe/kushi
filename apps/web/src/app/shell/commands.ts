import { useEffect, useEffectEvent } from "react";
import { commandNames, type CommandName, shortcutOf } from "@kushi/core/core/keyboard/index.ts";
import { isShortcut } from "../../editor/view/index.ts";

/**
 * A command that is there but cannot run for now, and why: 改名 offline
 * (離線時無法改名). Its menus list it, off, the reason under them (Menu in
 * docs/design-system.md); the command palette leaves it out and its
 * shortcut does nothing, as for a command with no action.
 */
export type OffWithReason = { readonly off: string };

/** What a command does now, or why it cannot for now. */
export type CommandAction = (() => void) | OffWithReason;

/**
 * What each command does in the vault open now, by its name in the command
 * registry (`@kushi/core/core/keyboard`'s `commands`, which holds its title
 * and shortcut). A command with no action here is not there now: no menu
 * lists it, the command palette leaves it out and its shortcut does
 * nothing. The shell builds the actions on each render, so whether a
 * command can run is decided from the shell's state there
 * (`remote === undefined ? undefined : ...`).
 */
export type CommandActions = { readonly [Command in CommandName]?: CommandAction };

/** What `command` does now; undefined when it is not there or is off. */
export const runnable = (
  actions: CommandActions,
  command: CommandName,
): (() => void) | undefined => {
  const action = actions[command];
  return typeof action === "function" ? action : undefined;
};

/** The commands that can run now, in the registry's order. */
export const availableCommands = (actions: CommandActions): readonly CommandName[] =>
  commandNames.filter((command) => runnable(actions, command) !== undefined);

/**
 * Runs a global command's action on its shortcut, wherever the focus is:
 * the sidebar's ⌘⇧\ or Ctrl+Shift+\, the quick switcher's ⌘O or Ctrl+O,
 * the command palette's ⌘P or Ctrl+P. A command with no action now lets its
 * keys through.
 */
export const useCommandShortcuts = (actions: CommandActions): void => {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    for (const command of availableCommands(actions)) {
      if (shortcutOf(command)?.scope !== "global" || !isShortcut(command, event)) continue;
      event.preventDefault();
      runnable(actions, command)?.();
      return;
    }
  });
  useEffect(() => {
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
};
