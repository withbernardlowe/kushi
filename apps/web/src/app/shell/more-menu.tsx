import { CommandMenu } from "./command-menu.tsx";
import type { CommandActions } from "./commands.ts";

/**
 * The top bar's ⋯ menu (Menu in docs/design-system.md): 快速切換… with its
 * shortcut, for now. The vault's and the app's actions are in the vault
 * menu (VaultMenu); ⋯ is to hold this note's.
 */
export const MoreMenu = (props: { readonly actions: CommandActions }) => (
  <CommandMenu
    commands={["quickSwitcher"]}
    actions={props.actions}
    className="top-bar-button"
    label="更多"
  >
    <MoreIcon />
  </CommandMenu>
);

/** ⋯: three dots, 16px, in the text colour (Icons in docs/design-system.md). */
export const MoreIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <circle cx="3.5" cy="8" r="1.25" />
    <circle cx="8" cy="8" r="1.25" />
    <circle cx="12.5" cy="8" r="1.25" />
  </svg>
);
