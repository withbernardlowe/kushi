import { useSyncExternalStore } from "react";
import { ChevronDownIcon } from "../icons.tsx";
import { subscribeToTheme, themeInEffect } from "../theme/theme.ts";
import { runningBuild } from "../update/running-build.ts";
import type { CommandActions } from "./commands.ts";
import { MenuButton } from "./menu-button.tsx";

/**
 * The vault menu (筆記庫選單, AppShell in docs/design-system.md): the open
 * vault's name at the top of the sidebar, or of the list page in the phone
 * layout, a button for a menu of what acts on the whole vault or the app.
 * 離線存取… and 活動紀錄 are there only for a vault on a server, as their
 * commands have an action only there. It ends with 深色 and 版本, which the
 * window's corner has until a vault is open. In the phone layout it opens as
 * a Bottom Sheet.
 */
export const VaultMenu = (props: {
  readonly vaultName: string;
  readonly actions: CommandActions;
}) => {
  const theme = useSyncExternalStore(subscribeToTheme, themeInEffect);
  return (
    <MenuButton
      commands={[
        ["offlineAccess", "activityLog", "switchVault"],
        ["markProblem"],
        ["toggleTheme", "version"],
      ]}
      actions={props.actions}
      values={{ toggleTheme: theme === "dark" ? "開" : "關", version: runningBuild.commit }}
      className="vault-menu-button"
      menuClassName="vault-menu"
      title={props.vaultName}
      sheetLabel="筆記庫選單"
    >
      <span className="vault-menu-name">{props.vaultName}</span>
      <ChevronDownIcon />
    </MenuButton>
  );
};
