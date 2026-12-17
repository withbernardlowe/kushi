import { Outlet } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { NoticeArea } from "../notice/notice-area.tsx";
import { useNotices } from "../notice/notices.ts";
import { FileTree } from "../vault/file-tree.tsx";
import { createImportRun, ImportRunContext } from "../vault/import-progress.ts";
import { useRemoteStatus } from "../vault/remote-status.ts";
import { VaultContext } from "../vault/vault-context.ts";
import { Breadcrumb } from "./breadcrumb.tsx";
import { useImmersion } from "./immersion.ts";
import { MoreMenu } from "./more-menu.tsx";
import { OfflineAccessDialog } from "./offline-access-dialog.tsx";
import { QuickSwitcher } from "./quick-switcher.tsx";
import { useGlobalShortcut } from "./shortcuts.ts";
import { useSidebarOpen } from "./sidebar-open.ts";
import { SyncStatus } from "./sync-status.tsx";

/**
 * The writing screen with a vault open (AppShell in docs/design-system.md):
 * the top bar, the sidebar that opens and closes, and the main area.
 */
export const VaultShell = (props: {
  readonly vault: Vault;
  /** Asks for another folder and opens it as the vault, from 開啟其他目錄. */
  readonly onOpenOther: () => void;
  /** Shows the vault list, from 切換筆記庫…. */
  readonly onSwitchVault: () => void;
}) => {
  // The vault's notices, shown in the bottom right; only danger ones while immersed.
  const notices = useNotices();
  const [sidebarOpen, toggleSidebar] = useSidebarOpen();
  useGlobalShortcut("toggleSidebar", toggleSidebar);
  const [switching, setSwitching] = useState(false);
  const openSwitcher = useCallback(() => setSwitching(true), []);
  useGlobalShortcut("quickSwitcher", openSwitcher);
  const main = useRef<HTMLElement>(null);
  const [immersed, reveal] = useImmersion(main);
  const remote = useRemoteStatus(props.vault);
  const [settingOfflineAccess, setSettingOfflineAccess] = useState(false);
  // The shell is made again for each vault, so an import belongs to the vault it runs in.
  const [importRun] = useState(createImportRun);
  return (
    <VaultContext value={props.vault}>
      <ImportRunContext value={importRun}>
        <div className="app-shell" data-sidebar={sidebarOpen ? "open" : "closed"}>
          <header className="top-bar" data-immersed={immersed} onFocus={reveal}>
            <button
              type="button"
              className="top-bar-button"
              aria-label="側欄"
              aria-expanded={sidebarOpen}
              onClick={toggleSidebar}
            >
              <SidebarIcon />
            </button>
            <Breadcrumb />
            {remote !== undefined && <SyncStatus vaultName={props.vault.name} remote={remote} />}
            <MoreMenu
              onOpenOther={props.onOpenOther}
              onQuickSwitcher={openSwitcher}
              onSwitchVault={props.onSwitchVault}
              {...(remote === undefined
                ? {}
                : { onOfflineAccess: () => setSettingOfflineAccess(true) })}
            />
          </header>
          <aside className="sidebar" hidden={!sidebarOpen}>
            <FileTree />
          </aside>
          <main ref={main} className="app-main">
            <Outlet />
          </main>
        </div>
        <NoticeArea notices={notices} immersed={immersed} />
        <QuickSwitcher open={switching} onClose={() => setSwitching(false)} />
        {remote !== undefined && settingOfflineAccess && (
          <OfflineAccessDialog
            vaultName={props.vault.name}
            current={remote.offlineAccess}
            onApply={remote.setOfflineAccess}
            onClose={() => setSettingOfflineAccess(false)}
          />
        )}
      </ImportRunContext>
    </VaultContext>
  );
};

/** ☰: three lines, 16px, 1.5 stroke with round caps (Icons in docs/design-system.md). */
const SidebarIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path d="M2.5 4h11M2.5 8h11M2.5 12h11" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);
