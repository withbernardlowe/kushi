import { nameOf, type NotePath, withoutNoteExtension } from "@kushi/core/core/vault/index.ts";
import { MenuButton } from "./menu-button.tsx";
import { MoreIcon } from "../icons.tsx";
import type { CommandActions } from "./commands.ts";

/**
 * The top bar's ⋯, the menu of the note open (這篇筆記的選單; AppShell and
 * Menu in docs/design-system.md): 改名、搬移到… / 列印…. The vault's and the
 * app's actions are in the vault menu (VaultMenu). The shell shows it only
 * while a note is open.
 */
export const NoteMenu = (props: { readonly note: NotePath; readonly actions: CommandActions }) => (
  <MenuButton
    commands={[["renameNote", "moveNote"], ["print"]]}
    actions={props.actions}
    className="top-bar-button"
    label="這篇筆記的選單"
    sheetLabel="這篇筆記的選單"
    sheetTitle={withoutNoteExtension(nameOf(props.note))}
  >
    <MoreIcon />
  </MenuButton>
);
