import {
  type CommandName,
  isCommandKeyOnly as isCommandKeyOnlyOn,
  matches,
  type Platform,
} from "@kushi/core/core/keyboard/index.ts";

/** The platform Kushi runs on: Apple's, where ⌘ is the command key, or another, where Ctrl is. */
export const platform = (): Platform =>
  /Mac|iPhone|iPad/u.test(navigator.userAgent) ? "apple" : "other";

/** Whether a key press is a shortcut of the command on this platform, never during an IME composition. */
export const isShortcut = (command: CommandName, event: KeyboardEvent): boolean =>
  matches(command, event, platform());

/** Whether only the command key is held: ⌘ on Apple platforms, Ctrl elsewhere. */
export const isCommandKeyOnly = (event: KeyboardEvent | MouseEvent): boolean =>
  isCommandKeyOnlyOn(event, platform());
