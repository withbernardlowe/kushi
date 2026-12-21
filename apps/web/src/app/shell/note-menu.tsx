import { CommandMenu } from "./command-menu.tsx";
import type { CommandActions } from "./commands.ts";

/**
 * The top bar's ⋯, the menu of the note open (這篇筆記的選單; AppShell and
 * Menu in docs/design-system.md): 改名、搬移到… / 列印…. The vault's and the
 * app's actions are in the vault menu (VaultMenu). The shell shows it only
 * while a note is open.
 */
export const NoteMenu = (props: { readonly actions: CommandActions }) => (
  <CommandMenu
    commands={[["renameNote", "moveNote"], ["print"]]}
    actions={props.actions}
    className="top-bar-button"
    label="這篇筆記的選單"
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
