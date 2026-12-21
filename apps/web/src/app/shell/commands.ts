import { useEffect, useEffectEvent } from "react";
import { commandNames, type CommandName, shortcutOf } from "@kushi/core/core/keyboard/index.ts";
import { isShortcut } from "../../editor/view/index.ts";

/**
 * What each command does in the vault open now, by its name in the command
 * registry (`@kushi/core/core/keyboard`'s `commands`, which holds its title
 * and shortcut). A command with no action here cannot run now: the command
 * palette leaves it out and its shortcut does nothing. The shell builds the
 * actions on each render, so whether a command can run is decided from the
 * shell's state there (`remote === undefined ? undefined : ...`).
 */
export type CommandActions = { readonly [Command in CommandName]?: () => void };

/** The commands that can run now, in the registry's order. */
export const availableCommands = (actions: CommandActions): readonly CommandName[] =>
  commandNames.filter((command) => actions[command] !== undefined);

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
      actions[command]?.();
      return;
    }
  });
  useEffect(() => {
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
};
