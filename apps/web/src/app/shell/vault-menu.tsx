import { useContext, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDownIcon } from "../icons.tsx";
import { subscribeToTheme, themeInEffect, toggleTheme } from "../theme/theme.ts";
import { runningBuild } from "../update/running-build.ts";
import { UpdaterContext } from "../update/update-context.ts";
import { VersionSheet } from "../update/version-sheet.tsx";
import type { CommandActions } from "./commands.ts";
import { MenuButton } from "./menu-button.tsx";
import { usePhoneLayout } from "./phone-layout.ts";

/**
 * The vault menu (筆記庫選單, AppShell in docs/design-system.md): the open
 * vault's name at the top of the sidebar, or of the list page in the phone
 * layout, a button for a menu of what acts on the whole vault or the app.
 * 離線存取…, 活動紀錄 and 標記問題… are there only for a vault on a server, as
 * their commands have an action only there. In the phone layout it opens as a
 * Bottom Sheet and ends with what
 * the window's corner has on a computer: 深色 and 版本.
 */
export const VaultMenu = (props: {
  readonly vaultName: string;
  readonly actions: CommandActions;
}) => {
  const phone = usePhoneLayout();
  const theme = useSyncExternalStore(subscribeToTheme, themeInEffect);
  const updater = useContext(UpdaterContext);
  const button = useRef<HTMLButtonElement>(null);
  const [versionOpen, setVersionOpen] = useState(false);
  const app = [
    { label: "深色", value: theme === "dark" ? "開" : "關", run: toggleTheme },
    { label: "版本", value: runningBuild.commit, run: () => setVersionOpen(true) },
  ];
  return (
    <>
      <MenuButton
        buttonRef={button}
        commands={[["offlineAccess", "activityLog", "switchVault"], ["markProblem"]]}
        actions={props.actions}
        {...(phone ? { more: app } : {})}
        className="vault-menu-button"
        menuClassName="vault-menu"
        title={props.vaultName}
        sheetLabel="筆記庫選單"
      >
        <span className="vault-menu-name">{props.vaultName}</span>
        <ChevronDownIcon />
      </MenuButton>
      {phone && versionOpen && (
        <VersionSheet updater={updater} opener={button} onClose={() => setVersionOpen(false)} />
      )}
    </>
  );
};
