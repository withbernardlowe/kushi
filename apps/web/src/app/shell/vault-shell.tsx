import {
  Link,
  Outlet,
  useMatch,
  useNavigate,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  folderOf,
  foldersTo,
  isNote,
  isWithin,
  nameOf,
  type NotePath,
  type Vault,
} from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import type { VaultAdapter } from "@kushi/core/sync/capabilities.ts";
import {
  type BrowserOfflineAccess,
  type OfflineAccess,
  remoteOf,
  type SyncedAdapter,
  type SyncToFolderFailed,
} from "../../adapters/remote-vault.ts";
import type { AsyncResult } from "@kushi/core/lib/result/index.ts";
import { NoticeArea } from "../notice/notice-area.tsx";
import { useNotices } from "../notice/notices.ts";
import { DropImport } from "../vault/drop-import.tsx";
import { useExpandedFolders } from "../vault/expanded-folders.ts";
import { FileTree, type FileTreeHandle } from "../vault/file-tree.tsx";
import {
  FolderGone,
  FolderPage,
  type FolderPageHandle,
  FolderPageMenu,
  FolderPageTitle,
  type FolderTrail,
} from "../vault/folder-page.tsx";
import { useFilterFolder } from "../vault/filter-folder.ts";
import {
  createImportRun,
  ImportRunContext,
  useConfirmLeavingWhileImporting,
} from "../vault/import-progress.ts";
import { createLeftListPlace } from "../vault/list-place.ts";
import { MoveEntryDialog } from "../vault/move-dialog.tsx";
import { useMoves } from "../vault/moves.ts";
import { useNewNote } from "../vault/new-note.ts";
import { NoteList } from "../vault/note-list.tsx";
import { renamingOff, useRemoteStatus } from "../vault/remote-status.ts";
import { useSaving } from "../vault/saving-context.ts";
import { loadSidebarView, type SidebarView, storeSidebarView } from "../vault/sidebar-view.ts";
import { VaultContext } from "../vault/vault-context.ts";
import { BackIcon, FolderIcon, SearchIcon } from "../icons.tsx";
import { useFileAddress, useFolderAddress } from "./addresses.ts";
import { Breadcrumb, NotePlace } from "./breadcrumb.tsx";
import { useImmersion } from "./immersion.ts";
import { LocalCopyFolderDialog, type NonEmptyFolder } from "./local-copy-folder-dialog.tsx";
import { type CommandActions, useCommandShortcuts } from "./commands.ts";
import { NoteMenu } from "./note-menu.tsx";
import { useListFocus, useTopBarLetsGo } from "./page-focus.ts";
import { usePhoneLayout } from "./phone-layout.ts";
import {
  BrowseFoldersEntry,
  NewNoteButton,
  NewNoteEntry,
  RecentlyModifiedEntry,
  SearchEntry,
} from "./sidebar-entries.tsx";
import { VaultMenu } from "./vault-menu.tsx";
import { OfflineAccessDialog, offlineAccessLabel } from "./offline-access-dialog.tsx";
import { QuickSwitcher, type QuickSwitcherOpening } from "./quick-switcher.tsx";
import { useSidebarOpen } from "./sidebar-open.ts";
import { StopSyncDialog } from "./stop-sync-dialog.tsx";
import { SyncStatus } from "./sync-status.tsx";

/**
 * The writing screen with a vault open (AppShell in docs/design-system.md):
 * the top bar, the sidebar that opens and closes, and the main area. The
 * phone layout (MobileShell there) shows one page at a time instead: at `/`
 * the list page, which is the sidebar's note list over the whole screen,
 * and elsewhere the main area, with the folder page in it at `/f/…`. Both are the same elements in both layouts,
 * so the editor and the list stay as they are when the width crosses 720px,
 * and the list page only hides behind a note.
 */
export const VaultShell = (props: {
  readonly vault: Vault;
  /** Opens `adapter` in place of the vault open now: the same vault, read and written elsewhere. */
  readonly onSwitch?: (adapter: VaultAdapter) => void;
  /** Shows the vault list, from 切換筆記庫…. */
  readonly onSwitchVault: () => void;
  /**
   * 離線存取 chosen in the vault list that takes the open vault (a folder
   * to pick, or 停止同步 to confirm), applied once the vault is open.
   */
  readonly applying?: OfflineAccess;
}) => {
  // The vault's notices, shown in the bottom right; only danger ones while immersed.
  const notices = useNotices();
  const [sidebarOpen, toggleSidebar] = useSidebarOpen();
  // The shell is made again for each vault, so this is the open vault's.
  const [sidebarView, setSidebarView] = useState(() => loadSidebarView(props.vault.name));
  /** The button that switches what the sidebar shows: 瀏覽目錄… or 最近修改, whichever is there. */
  const expandedFolders = useExpandedFolders(props.vault, sidebarView === "folders");
  const switchView = useRef<HTMLButtonElement>(null);
  /** Shows `view` in the sidebar from now on; the button pressed goes, so the focus is put on the one back. */
  const showInSidebar = (view: SidebarView) => {
    storeSidebarView(props.vault.name, view);
    flushSync(() => setSidebarView(view));
    switchView.current?.focus();
  };
  const fileTree = useRef<FileTreeHandle>(null);
  /** Shows `folder` open in the file tree, in the sidebar from now on, with the focus on its row. */
  const browse = (folder: NotePath) => {
    storeSidebarView(props.vault.name, "folders");
    flushSync(() => {
      if (!sidebarOpen) toggleSidebar();
      setSidebarView("folders");
      expandedFolders.expand(foldersTo(folder));
    });
    fileTree.current?.focusRow(folder);
  };
  /** The filter folder (篩選目錄) the note list is narrowed to; undefined for the whole vault (全部). */
  const { filterFolder, choose, followMove } = useFilterFolder(props.vault.name);
  /** How the quick switcher is open: matching notes, or commands (the command palette). */
  const [switching, setSwitching] = useState<QuickSwitcherOpening | undefined>(undefined);
  const openSwitcher = useCallback(() => setSwitching({ mode: "notes" }), []);
  const main = useRef<HTMLElement>(null);
  const [typing, reveal] = useImmersion(main);
  const navigate = useNavigate();
  const { clock, listEntry } = useRouteContext({ from: "__root__" });
  const readActivity = remoteOf(props.vault)?.activity;
  const remote = useRemoteStatus(props.vault);
  const [settingOfflineAccess, setSettingOfflineAccess] = useState(false);
  const { openNotes } = useSaving();
  const file = useFileAddress();
  const note = file !== undefined && isNote(file) ? file : undefined;
  const phone = usePhoneLayout();
  const atRoot = useMatch({ from: "/", shouldThrow: false }) !== undefined;
  /** The phone layout's list page shows now. */
  const onListPage = phone && atRoot;
  const listPage = useRef<HTMLDivElement>(null);
  /** Where the list page is while the computer's layout shows the file tree in its place. */
  const [leftPlace] = useState(createLeftListPlace);
  useListFocus(listPage, onListPage, note);
  const topBar = useRef<HTMLElement>(null);
  useTopBarLetsGo(topBar);
  /** The folder the address names (`/f/…`), which the phone layout has a page for. */
  const atFolder = useFolderAddress(useMoves());
  const onFolderPage = phone && atFolder !== undefined;
  // Naming a folder on its page is not writing.
  const immersed = typing && !onFolderPage;
  /** The folder the address names, wherever it was moved to; undefined for the root, and with none. */
  const folder = atFolder?._tag === "There" ? atFolder.folder : undefined;
  const folderPage = useRef<FolderPageHandle>(null);
  const folderMenu = useRef<HTMLButtonElement>(null);
  const folderTrail = useRef<FolderTrail>({ last: undefined, scrolled: new Map() });
  useEffect(() => {
    folderTrail.current.last = note ?? folder;
  }, [note, folder]);
  const router = useRouter();
  // Moved in Kushi, the folder's address follows it, once it is listed there.
  useEffect(() => {
    if (folder === undefined) return;
    const matched = router.matchRoute({ to: "/f/$" });
    if (matched === false) return;
    const { _splat: path } = matched;
    if (path === folder) return;
    void navigate({ to: "/f/$", params: { _splat: folder }, replace: true });
  }, [folder, navigate, router]);
  /** Goes up to the page of the folder `to`, the root when undefined. */
  const goUpTo = (to: NotePath | undefined) =>
    listEntry.goUpTo(router.buildLocation({ to: "/f/$", params: { _splat: to ?? "" } }).href);
  /** ‹ on the folder page: undefined at the root, which has only the list above it. */
  const goUp = !onFolderPage
    ? undefined
    : atFolder._tag === "Gone"
      ? () => goUpTo(atFolder.above)
      : folder === undefined
        ? undefined
        : () => goUpTo(folderOf(folder));
  /** The folder shown, deleted from its page: goes up, unless another page was opened meanwhile. */
  const leaveDeleted = (deleted: NotePath) => {
    const matched = router.matchRoute({ to: "/f/$" });
    if (matched === false) return;
    const { _splat: path = "" } = matched;
    if (!isWithin(path, deleted)) return;
    // Its row is still listed above, but is about to go.
    folderTrail.current.last = undefined;
    goUpTo(folderOf(deleted));
  };
  // The computer's layout has the file tree for the folder the address names:
  // shown, and open down to it, as the address or the layout comes to be so.
  const inTree = phone ? undefined : atFolder;
  const inTreeAt = inTree === undefined ? undefined : `/${folder ?? ""}`;
  const [shownInTree, setShownInTree] = useState<string | undefined>(undefined);
  if (inTreeAt !== shownInTree) {
    setShownInTree(inTreeAt);
    if (inTreeAt !== undefined) {
      setSidebarView("folders");
      if (!sidebarOpen) toggleSidebar();
      if (folder !== undefined) expandedFolders.expand(foldersTo(folder));
    }
  }
  // Typing is over once the note is put away: the next one starts with its top bar.
  useEffect(() => {
    if (onListPage) reveal();
    return onFolderPage ? reveal : undefined;
  }, [onListPage, onFolderPage, reveal]);
  /** The note 搬移到… is open for, from ⋯ or the command palette. */
  const [movingNote, setMovingNote] = useState<NotePath | undefined>(undefined);
  /** Why renaming and moving the note are off now; undefined while they are not. */
  const noteRenamingOff = renamingOff(remote, note);
  /** The choice 停止同步 waits to be confirmed for; undefined while it is not asked. */
  const [stopping, setStopping] = useState<BrowserOfflineAccess | undefined>(undefined);
  const { onSwitch } = props;
  /** A folder picked that is not empty, with how to upload it when it can be; undefined when none. */
  const [nonEmpty, setNonEmpty] = useState<
    | {
        readonly picked: NonEmptyFolder;
        readonly upload?: () => AsyncResult<SyncedAdapter, SyncToFolderFailed>;
      }
    | undefined
  >(undefined);
  const folderFailed = () =>
    notices.show({
      key: "local-copy-failed",
      tone: "danger",
      text: "沒辦法使用這個電腦上的目錄。",
    });
  /** Asks for a folder on this computer, then reads and writes the vault there, or says why not. */
  const pickFolder = (syncToFolder: NonNullable<NonNullable<typeof remote>["syncToFolder"]>) =>
    void syncToFolder().then((outcome) =>
      match(outcome, {
        Ok: ({ value }) => {
          if (value._tag === "Synced") onSwitch?.(value.adapter);
          if (value._tag === "UploadExisting") {
            setNonEmpty({ picked: value, upload: value.upload });
          }
          if (value._tag === "NotEmpty") setNonEmpty({ picked: value });
        },
        Err: folderFailed,
      }),
    );
  /** Applies 離線存取: 同步到電腦上的目錄 asks for the folder, then reads and writes the vault there. */
  const applyOfflineAccess = (access: OfflineAccess) => {
    if (remote === undefined) return;
    // Away from a folder on this computer: 停止同步 asks first.
    if (access !== "folder" && remote.stopSync !== undefined) {
      setStopping(access);
      return;
    }
    const syncToFolder = remote.syncToFolder;
    if (access !== "folder" || syncToFolder === undefined) {
      remote.setOfflineAccess(access);
      return;
    }
    pickFolder(syncToFolder);
  };
  /** Stops syncing to the folder on this computer, and opens the vault as it is kept from now on. */
  const stopSync = (access: BrowserOfflineAccess) => {
    void remote?.stopSync?.(access).then((stopped) =>
      match(stopped, {
        Ok: ({ value }) => onSwitch?.(value),
        Err: () =>
          notices.show({
            key: "stop-sync-failed",
            tone: "danger",
            text: `沒辦法刪掉電腦上的「${remote.localFolder ?? ""}」目錄裡的 .kushi/local/，還在同步。`,
          }),
      }),
    );
  };
  /** 繼續使用「〈目錄〉」: asked in the click, so the browser may ask the person. */
  const allowFolder = () => {
    void remote?.allowFolder?.().then((adapter?: SyncedAdapter) => {
      if (adapter !== undefined) onSwitch?.(adapter);
    });
  };
  const applyChosen = useEffectEvent((access: OfflineAccess) => applyOfflineAccess(access));
  const ready = remote !== undefined;
  // Once: the shell is made again for each vault opened.
  const applied = useRef(false);
  useEffect(() => {
    if (props.applying === undefined || !ready || applied.current) return;
    applied.current = true;
    applyChosen(props.applying);
  }, [props.applying, ready]);
  // The shell is made again for each vault, so an import belongs to the vault it runs in.
  const [importRun] = useState(createImportRun);
  useConfirmLeavingWhileImporting(importRun);
  /** 改名 and 搬移到… for the note open, off with why while renaming is; none with no note open. */
  const noteActions = (): CommandActions => {
    if (note === undefined) return {};
    if (noteRenamingOff !== undefined) {
      const off = { off: noteRenamingOff };
      return { renameNote: off, moveNote: off };
    }
    return {
      renameNote: () => openNotes.editName(note),
      moveNote: () => setMovingNote(note),
    };
  };
  const makeNote = useNewNote(props.vault);
  /**
   * 新增筆記, whichever note is open: on the folder page, in its folder;
   * elsewhere in the filter folder while the sidebar
   * is on the note list, closed or not, as the phone layout always is; at the
   * root while it is on the file tree, where the filter folder cannot be seen.
   */
  const showsList = phone || sidebarView === "notes";
  const newNote = () => void makeNote(onFolderPage ? folder : showsList ? filterFolder : undefined);
  /** What each command does here; one left out cannot run now (commands.ts). */
  const actions: CommandActions = {
    // The phone layout has no sidebar.
    ...(phone ? {} : { toggleSidebar }),
    quickSwitcher: openSwitcher,
    newNote,
    commandPalette: () => setSwitching({ mode: "commands" }),
    print: () => window.print(),
    ...(remote === undefined ? {} : { offlineAccess: () => setSettingOfflineAccess(true) }),
    ...(readActivity === undefined
      ? {}
      : { activityLog: () => void navigate({ to: "/activity" }) }),
    switchVault: props.onSwitchVault,
    ...noteActions(),
  };
  useCommandShortcuts(actions);
  return (
    <VaultContext value={props.vault}>
      <ImportRunContext value={importRun}>
        <div
          className="app-shell"
          data-sidebar={sidebarOpen ? "open" : "closed"}
          data-page={phone ? (onListPage ? "list" : onFolderPage ? "folder" : "note") : undefined}
        >
          {/* ⋯ and the sync status keep their places in both layouts, and so their open menus' focus. */}
          <header ref={topBar} className="top-bar" data-immersed={immersed} onFocus={reveal}>
            {phone ? (
              onListPage ? (
                <VaultMenu vaultName={props.vault.name} actions={actions} />
              ) : (
                <button
                  // Made again for each folder, so that the focus goes to the new page.
                  key={onFolderPage ? `folder:${folder ?? ""}` : "note"}
                  type="button"
                  className="top-bar-button"
                  aria-label={goUp === undefined ? "回到清單" : "回到上一層"}
                  onClick={goUp ?? listEntry.goToList}
                >
                  <BackIcon />
                </button>
              )
            ) : (
              <button
                type="button"
                className="top-bar-button"
                aria-label="側欄"
                aria-expanded={sidebarOpen}
                onClick={toggleSidebar}
              >
                <SidebarIcon />
              </button>
            )}
            {phone ? (
              onFolderPage ? (
                atFolder._tag === "There" && (
                  <FolderPageTitle
                    key={folder ?? ""}
                    name={folder === undefined ? props.vault.name : nameOf(folder)}
                  />
                )
              ) : (
                !onListPage && (
                  <NotePlace
                    onBrowse={(to) => void navigate({ to: "/f/$", params: { _splat: to } })}
                  />
                )
              )
            ) : (
              <Breadcrumb onBrowse={browse} />
            )}
            <SyncStatus
              vaultName={props.vault.name}
              remote={remote}
              onAllowFolder={allowFolder}
              onOpenFile={(path) => void navigate({ to: "/n/$", params: { _splat: path } })}
              {...(readActivity === undefined
                ? {}
                : { activity: { read: readActivity, now: clock.now } })}
              {...(phone ? { quiet: onListPage ? "dot" : "hidden" } : {})}
            />
            {onListPage && (
              <Link
                to="/f/$"
                params={{ _splat: filterFolder ?? "" }}
                className="top-bar-button"
                aria-label="瀏覽目錄"
              >
                <FolderIcon />
              </Link>
            )}
            {onListPage && (
              <button
                type="button"
                className="top-bar-button"
                aria-label="搜尋"
                aria-haspopup="dialog"
                onClick={openSwitcher}
              >
                <SearchIcon />
              </button>
            )}
            {note !== undefined && <NoteMenu note={note} actions={actions} />}
            {onFolderPage && atFolder._tag === "There" && (
              <FolderPageMenu
                folder={folder}
                page={folderPage}
                buttonRef={folderMenu}
                onNewNote={newNote}
              />
            )}
          </header>
          <DropImport>
            {/* Not an <aside>: in the phone layout it is the page itself. */}
            <div
              ref={listPage}
              role={phone ? "main" : "complementary"}
              className={phone ? "phone-page list-page" : "sidebar"}
              hidden={!phone && !sidebarOpen}
            >
              {phone && <h1 className="visually-hidden">筆記清單</h1>}
              {!phone && (
                <div className="sidebar-head">
                  <VaultMenu vaultName={props.vault.name} actions={actions} />
                  <SearchEntry onOpen={openSwitcher} />
                  {sidebarView === "folders" && (
                    <RecentlyModifiedEntry ref={switchView} onBack={() => showInSidebar("notes")} />
                  )}
                </div>
              )}
              {!showsList ? (
                <div className="sidebar-body">
                  <FileTree
                    ref={fileTree}
                    folders={expandedFolders}
                    reveal={folder}
                    onMoved={followMove}
                  />
                </div>
              ) : (
                <NoteList
                  filterFolder={filterFolder}
                  onFilter={choose}
                  leftPlace={phone ? leftPlace : undefined}
                />
              )}
              {phone ? (
                <NewNoteButton onNewNote={newNote} />
              ) : (
                <div className="sidebar-foot">
                  <NewNoteEntry onNewNote={newNote} />
                  {sidebarView === "notes" && (
                    <BrowseFoldersEntry
                      ref={switchView}
                      onBrowse={() => showInSidebar("folders")}
                    />
                  )}
                </div>
              )}
            </div>
          </DropImport>
          <main ref={main} className="app-main" hidden={onListPage}>
            {!onFolderPage ? (
              <Outlet />
            ) : atFolder._tag === "Gone" ? (
              <FolderGone />
            ) : (
              <FolderPage
                key={folder ?? ""}
                ref={folderPage}
                folder={folder}
                trail={folderTrail}
                menuButton={folderMenu}
                onNewNote={newNote}
                onMoved={(from, to) => {
                  expandedFolders.moved(from, to);
                  followMove(from, to);
                }}
                onDeleted={leaveDeleted}
              />
            )}
          </main>
        </div>
        <NoticeArea notices={notices} immersed={immersed} />
        <QuickSwitcher
          opening={switching}
          commands={actions}
          onClose={() => setSwitching(undefined)}
        />
        {/* The dialog gives the focus back to where 搬移到… started: ⋯, or the editor. */}
        <MoveEntryDialog moving={movingNote} onEnd={() => setMovingNote(undefined)} />
        {remote !== undefined && settingOfflineAccess && (
          <OfflineAccessDialog
            vaultName={props.vault.name}
            current={remote.offlineAccess}
            canSyncToFolder={remote.syncToFolder !== undefined}
            onApply={applyOfflineAccess}
            onClose={() => setSettingOfflineAccess(false)}
          />
        )}
        {remote !== undefined && stopping !== undefined && (
          <StopSyncDialog
            folder={remote.localFolder ?? props.vault.name}
            vaultName={props.vault.name}
            next={offlineAccessLabel(stopping)}
            unsent={remote.online ? 0 : remote.pending}
            onStop={() => stopSync(stopping)}
            onClose={() => setStopping(undefined)}
          />
        )}
        {nonEmpty !== undefined && (
          <LocalCopyFolderDialog
            picked={nonEmpty.picked}
            vaultName={props.vault.name}
            onUpload={() => {
              setNonEmpty(undefined);
              void nonEmpty.upload?.().then((uploaded) =>
                match(uploaded, {
                  Ok: ({ value }) => onSwitch?.(value),
                  Err: folderFailed,
                }),
              );
            }}
            onPickOther={() => {
              setNonEmpty(undefined);
              if (remote?.syncToFolder !== undefined) pickFolder(remote.syncToFolder);
            }}
            onClose={() => setNonEmpty(undefined)}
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
