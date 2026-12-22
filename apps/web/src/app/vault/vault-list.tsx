import { type ReactNode, useId, useRef, useState } from "react";
import type { OfflineAccess } from "../../adapters/remote-vault.ts";
import type {
  ServerSignIn,
  ServerVaultRow,
  ServerVaults,
  VaultList,
} from "../../adapters/vault-source.ts";
import { unreachable } from "@kushi/core/lib/result/index.ts";
import type { LocalCopyRecord } from "../../adapters/local-copy-memory.ts";
import { BottomSheet } from "../shell/bottom-sheet.tsx";
import { MenuList } from "../shell/menu-list.tsx";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { useMenuButton } from "../shell/use-menu-button.ts";
import { MoreIcon } from "../icons.tsx";
import { agoLabel } from "../shell/sync-state.ts";
import { OfflineAccessDialog } from "../shell/offline-access-dialog.tsx";
import { CreateServerVault, hostOf, ServerConnect, troubleText } from "./server-sign-in.tsx";

/**
 * How this device keeps a vault, as its row says it: a folder on this
 * computer is local mode; a vault on a server says its Offline Access.
 */
export type RowAccess =
  | { readonly _tag: "Local" }
  | {
      readonly _tag: "Remote";
      readonly offlineAccess: OfflineAccess;
      /** The folder on this computer it syncs to, and when it last synced. */
      readonly localCopy?: LocalCopyRecord;
    };

const OFFLINE_ACCESS_TEXT: Readonly<Record<OfflineAccess, string>> = {
  opened: "只存看過的筆記",
  browser: "瀏覽器裡存全部筆記",
  folder: "同步到電腦上的目錄",
};

/** What a row says on its right, at `now`. */
export const accessText = (access: RowAccess, now = new Date()): string => {
  switch (access._tag) {
    case "Local":
      return "本機模式";
    case "Remote": {
      const copy = access.localCopy;
      if (access.offlineAccess !== "folder" || copy === undefined) {
        return OFFLINE_ACCESS_TEXT[access.offlineAccess];
      }
      const synced = copy.syncedAt === undefined ? "" : ` · ${agoLabel(copy.syncedAt, now)}同步`;
      return `同步到電腦上的「${copy.folder}」目錄${synced}`;
    }
    default:
      return unreachable(access);
  }
};

type VaultListProps = {
  readonly list: VaultList;
  /** What went wrong opening a vault, said above the buttons. */
  readonly problem?: string | undefined;
  /** Opens the folder `id` of the list. */
  readonly onOpenFolder: (id: string) => void;
  /** Asks for a folder on this computer and opens it. */
  readonly onPickFolder: () => void;
  /** The Kushi server, where the app offers it. */
  readonly server?: {
    readonly signIn: ServerSignIn;
    readonly onChoose: (vault: ServerVaultRow) => void;
    /** Creates a vault and opens it; false when the server would not. */
    readonly onCreate: (name: string) => Promise<boolean>;
    readonly onSetOfflineAccess: (vault: ServerVaultRow, access: OfflineAccess) => void;
    /** Asks the server again, after it could not be used. */
    readonly onRetry: () => void;
  };
};

/** Which form shows under the buttons, the person having asked for it. */
type Form = "connect" | "create" | undefined;

/**
 * What to do with no vault listed yet. A browser that cannot open folders
 * hears of the server; of folders only where there is no server either.
 */
const firstStepText = (canOpenFolders: boolean, hasServer: boolean): string => {
  if (canOpenFolders) return "選一個裝 Markdown 檔案的目錄當作筆記庫。";
  return hasServer
    ? "登入你的 Kushi 伺服器，打開那裡的筆記庫。"
    : "這個瀏覽器不能開啟電腦上的目錄。請改用 Chrome 或 Edge。";
};

/**
 * The vault list (VaultList in docs/design-system.md): the whole screen,
 * before a vault is open or from 切換筆記庫…. The folders on this computer,
 * then the vaults on the Kushi server signed in to, each row saying how
 * this device keeps it; under them, what can be done.
 */
export const VaultListScreen = (props: VaultListProps) => {
  const { list, server } = props;
  const [form, setForm] = useState<Form>(undefined);
  const [settingAccess, setSettingAccess] = useState<ServerVaultRow | undefined>(undefined);
  const nothingYet = list.folders.length === 0 && list.server === undefined;
  return (
    <div className="vault-list">
      {nothingYet && <p>{firstStepText(list.canOpenFolders, server !== undefined)}</p>}
      {list.folders.length > 0 && (
        <Group heading="這台電腦上的目錄">
          <ul className="vault-list-rows">
            {list.folders.map((folder) => (
              <Row
                key={folder.id}
                name={folder.name}
                icon={<FolderIcon />}
                access={{ _tag: "Local" }}
                onOpen={() => props.onOpenFolder(folder.id)}
              />
            ))}
          </ul>
        </Group>
      )}
      {list.server !== undefined && server !== undefined && (
        <ServerGroup
          vaults={list.server}
          signIn={server.signIn}
          onChoose={server.onChoose}
          onOfflineAccess={setSettingAccess}
          onRetry={server.onRetry}
        />
      )}
      <div className="vault-list-actions">
        {list.canOpenFolders && (
          <button type="button" className="button" onClick={props.onPickFolder}>
            開啟電腦上的目錄
          </button>
        )}
        {server !== undefined && list.server?._tag === "SignedIn" && (
          <button type="button" className="button" onClick={() => setForm("create")}>
            在伺服器建立筆記庫…
          </button>
        )}
        {server !== undefined && list.server === undefined && (
          <button type="button" className="button" onClick={() => setForm("connect")}>
            連到 Kushi 伺服器
          </button>
        )}
      </div>
      {server !== undefined && form === "connect" && list.server === undefined && (
        <ServerConnect server={server.signIn} />
      )}
      {server !== undefined && form === "create" && list.server?._tag === "SignedIn" && (
        <CreateServerVault onCreate={server.onCreate} />
      )}
      {props.problem !== undefined && (
        <p className="vault-list-problem" role="status">
          {props.problem}
        </p>
      )}
      {server !== undefined && settingAccess !== undefined && (
        <OfflineAccessDialog
          vaultName={settingAccess.name}
          current={settingAccess.offlineAccess}
          canSyncToFolder={server.signIn.canSyncToFolder}
          onApply={(access) => server.onSetOfflineAccess(settingAccess, access)}
          onClose={() => setSettingAccess(undefined)}
        />
      )}
    </div>
  );
};

/** One group of rows under its heading; `aside` sits at the heading's other end. */
const Group = (props: {
  readonly heading: string;
  readonly aside?: string;
  readonly children: ReactNode;
}) => {
  const headingId = useId();
  return (
    <section className="vault-list-group" aria-labelledby={headingId}>
      <h2 className="vault-list-heading">
        <span id={headingId}>{props.heading}</span>
        {props.aside !== undefined && <span>{props.aside}</span>}
      </h2>
      {props.children}
    </section>
  );
};

/** The server signed in to: its vaults, or why it cannot be used and what to do. */
const ServerGroup = (props: {
  readonly vaults: ServerVaults;
  readonly signIn: ServerSignIn;
  readonly onChoose: (vault: ServerVaultRow) => void;
  readonly onOfflineAccess: (vault: ServerVaultRow) => void;
  readonly onRetry: () => void;
}) => {
  const { vaults } = props;
  const host = hostOf(vaults.server);
  switch (vaults._tag) {
    case "SignedIn":
      return (
        <Group heading={host} aside="已登入">
          {vaults.vaults.length === 0 && <p className="vault-list-note">{host} 上還沒有筆記庫。</p>}
          <ul className="vault-list-rows">
            {vaults.vaults.map((vault) => (
              <Row
                key={vault.id}
                name={vault.name}
                icon={<CloudIcon />}
                access={{
                  _tag: "Remote",
                  offlineAccess: vault.offlineAccess,
                  ...(vault.localCopy === undefined ? {} : { localCopy: vault.localCopy }),
                }}
                onOpen={() => props.onChoose(vault)}
                onOfflineAccess={() => props.onOfflineAccess(vault)}
              />
            ))}
          </ul>
        </Group>
      );
    case "Trouble":
      return (
        <Group heading={host}>
          <p className="vault-list-note">{troubleText(vaults.server, vaults.trouble)}</p>
          <div className="vault-list-actions">
            {vaults.trouble === "signedOut" ? (
              <button
                type="button"
                className="button"
                onClick={() => void props.signIn.signIn(vaults.server)}
              >
                登入
              </button>
            ) : (
              <button type="button" className="button" onClick={props.onRetry}>
                再試一次
              </button>
            )}
          </div>
        </Group>
      );
    default:
      return unreachable(vaults);
  }
};

/**
 * One vault: a button that opens it, named by the vault, with how this
 * device keeps it as its description. A vault on a server has ⋯ at its
 * end, with 打開 and 離線存取….
 */
const Row = (props: {
  readonly name: string;
  readonly icon: ReactNode;
  readonly access: RowAccess;
  readonly onOpen: () => void;
  readonly onOfflineAccess?: () => void;
}) => {
  const ids = useId();
  const { onOfflineAccess } = props;
  return (
    <li className="vault-list-row">
      <button
        type="button"
        className="vault-list-open"
        aria-labelledby={`${ids}-name`}
        aria-describedby={`${ids}-access`}
        onClick={props.onOpen}
      >
        {props.icon}
        <span id={`${ids}-name`} className="vault-list-name">
          {props.name}
        </span>
        <span id={`${ids}-access`} className="vault-list-access">
          {accessText(props.access)}
        </span>
      </button>
      {onOfflineAccess !== undefined && (
        <RowMenu name={props.name} onOpen={props.onOpen} onOfflineAccess={onOfflineAccess} />
      )}
    </li>
  );
};

/**
 * A row's ⋯ menu (Menu in docs/design-system.md), as the top bar's works; in
 * the phone layout a Bottom Sheet under the vault's name.
 */
const RowMenu = (props: {
  readonly name: string;
  readonly onOpen: () => void;
  readonly onOfflineAccess: () => void;
}) => {
  const triggerId = useId();
  const { close, buttonProps, menuProps } = useMenuButton();
  const phone = usePhoneLayout();
  const button = useRef<HTMLButtonElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Out of the phone layout with the sheet open: it is gone, and stays gone when back.
  if (sheetOpen && !phone) setSheetOpen(false);

  const groups = [
    [
      { label: "打開", run: props.onOpen },
      { label: "離線存取…", run: props.onOfflineAccess },
    ],
  ];
  return (
    <>
      <button
        ref={button}
        type="button"
        id={triggerId}
        className="vault-list-more"
        aria-label="更多"
        {...(phone
          ? {
              "aria-haspopup": "dialog",
              "aria-expanded": sheetOpen,
              onClick: () => setSheetOpen(true),
            }
          : buttonProps)}
      >
        <MoreIcon />
      </button>
      {phone ? (
        sheetOpen && (
          <BottomSheet
            label="更多"
            title={props.name}
            opener={button}
            onClose={() => setSheetOpen(false)}
          >
            {(closeSheet) => (
              <MenuList
                groups={groups}
                labelledBy={triggerId}
                onChoose={(item) => {
                  closeSheet();
                  item.run();
                }}
              />
            )}
          </BottomSheet>
        )
      ) : (
        <div {...menuProps} className="menu">
          <MenuList
            groups={groups}
            labelledBy={triggerId}
            onChoose={(item) => {
              item.run();
              close();
            }}
          />
        </div>
      )}
    </>
  );
};

/** A folder, 16px, 1.5 stroke with round caps (Icons in docs/design-system.md). */
const FolderIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="M2 4.5h4l1.5 1.5H14v6.5H2z"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** A cloud, for a vault on a server. */
const CloudIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="M4.5 12.5h7a3 3 0 0 0 .4-6 4 4 0 0 0-7.7 1A2.5 2.5 0 0 0 4.5 12.5z"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
