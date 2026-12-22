import { MenuButton } from "./menu-button.tsx";
import type { CommandActions } from "./commands.ts";

/**
 * The vault menu (筆記庫選單, AppShell in docs/design-system.md): the open
 * vault's name at the top of the sidebar, a button for a menu of what acts
 * on the whole vault or the app. 離線存取… and 活動紀錄 are there only for a
 * vault on a server, as their commands have an action only there. In the
 * phone layout it opens as a Bottom Sheet.
 */
export const VaultMenu = (props: {
  readonly vaultName: string;
  readonly actions: CommandActions;
}) => (
  <MenuButton
    commands={[["offlineAccess", "activityLog", "switchVault"]]}
    actions={props.actions}
    className="vault-menu-button"
    menuClassName="vault-menu"
    title={props.vaultName}
    sheetLabel="筆記庫選單"
  >
    <span className="vault-menu-name">{props.vaultName}</span>
    <ChevronIcon />
  </MenuButton>
);

/** ⌄: a chevron pointing down, 14px in the sidebar (Icons in docs/design-system.md). */
const ChevronIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="M4.5 6.5 8 10l3.5-3.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
