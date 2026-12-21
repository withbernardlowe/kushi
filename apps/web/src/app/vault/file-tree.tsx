import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  childPath,
  folderOf,
  foldersAbove,
  isNote,
  movedAlong,
  nameOf,
  type NotePath,
  parseNotePath,
  splitExtension,
  untitledNotePath,
  type Vault,
  type VaultEntry,
} from "@kushi/core/core/vault/index.ts";
import { isShortcut } from "../../editor/view/index.ts";
import { type DroppedEntry, isDroppedEntry } from "../../adapters/dropped-entries.ts";
import { stampOf } from "@kushi/core/core/saving/conflict-copy.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { SIZE_LIMITS, type UnsyncedReason } from "@kushi/core/sync/index.ts";
import { reasonLabel } from "../shell/sync-state.ts";
import { EntryMenu, type MenuAt, type MenuTarget } from "./entry-menu.tsx";
import { menuGroups } from "./menu-items.ts";
import { remoteOf } from "../../adapters/remote-vault.ts";
import { ImportDialog } from "./import-dialog.tsx";
import { useImportRun } from "./import-progress.ts";
import {
  importInto,
  importNotice,
  type PendingImport,
  readDrop,
  shownFolder,
  sourceText,
} from "./importing.ts";
import { loadExpandedFolders, storeExpandedFolders } from "./expanded-folders.ts";
import { MoveDialog } from "./move-dialog.tsx";
import { useMoveEntry } from "./moving.ts";
import { useNotices } from "../notice/notices.ts";
import { showNotCreated } from "./not-created.ts";
import { OFFLINE_RENAME, useMovingWaits, useNewKeyPage, useRemoteStatus } from "./remote-status.ts";
import { RenameBox } from "./rename-box.tsx";
import { useSaving } from "./saving-context.ts";
import { useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** Whether `path` is listed anywhere in `entries`. */
const isListed = (entries: readonly VaultEntry[], path: NotePath): boolean =>
  entries.some(
    (entry) => entry.path === path || (entry.kind === "folder" && isListed(entry.children, path)),
  );

/** The path of every folder in `entries`, at every level. */
const folderPaths = (entries: readonly VaultEntry[]): NotePath[] =>
  entries.flatMap((entry) =>
    entry.kind === "folder" ? [entry.path, ...folderPaths(entry.children)] : [],
  );

/**
 * Forgets the open folders that are no longer in the vault (`there`):
 * moved or renamed outside Kushi, a folder is one gone and one added, and
 * the added one starts closed. When the open note's folders went, the note
 * is no longer revealed, so its folders open again once it is listed again.
 */
const forgetGoneFolders = (state: Opened, there: ReadonlySet<string>): Opened => {
  if ([...state.folders].every((path) => there.has(path))) return state;
  const revealedThere =
    state.revealed !== undefined && foldersAbove(state.revealed).every((path) => there.has(path));
  return {
    ...state,
    folders: new Set([...state.folders].filter((path) => there.has(path))),
    revealed: revealedThere ? state.revealed : undefined,
  };
};

/**
 * The open folders once the folder `from` is at `to`: it and the folders in
 * it stay open under their new paths.
 */
const movedFolders = (
  folders: ReadonlySet<string>,
  from: NotePath,
  to: NotePath,
): ReadonlySet<string> =>
  new Set(
    [...folders].map((path) =>
      match(parseNotePath(path), {
        Ok: ({ value }): string => movedAlong(value, from, to),
        Err: () => path,
      }),
    ),
  );

/** A row on screen: an entry whose folders above are all open. */
type Row = {
  readonly entry: VaultEntry;
  /** The folder it is in; undefined at the top. */
  readonly parent: NotePath | undefined;
};

/** The rows on screen, top to bottom. */
const visibleRows = (
  entries: readonly VaultEntry[],
  expanded: ReadonlySet<string>,
  parent?: NotePath,
): Row[] =>
  entries.flatMap((entry) => [
    { entry, parent },
    ...(entry.kind === "folder" && expanded.has(entry.path)
      ? visibleRows(entry.children, expanded, entry.path)
      : []),
  ]);

/**
 * Rows that can be the tree's Tab stop: folders and notes. Other files are
 * reached with the arrow keys only.
 */
const canTabTo = (entry: VaultEntry): boolean => entry.kind === "folder" || isNote(entry.path);

const FileName = (props: { readonly name: string }) => {
  const [base, extension] = splitExtension(props.name);
  return (
    <>
      {base}
      {extension !== "" && <span className="file-tree-ext">{extension}</span>}
    </>
  );
};

/**
 * A file the last sync to the folder on this computer left unsynced: a warn
 * triangle named 沒同步, saying why on hover.
 */
const UnsyncedMark = (props: { readonly reason: UnsyncedReason }) => (
  <span
    role="img"
    aria-label="沒同步"
    title={`沒同步：${reasonLabel(props.reason)}`}
    className="file-tree-unsynced"
  >
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.5 14.5 13.5h-13z" />
      <path d="M8 6.5v3M8 11.5v.01" />
    </svg>
  </span>
);

/** A file's name in its row, with the mark when it did not sync. */
const FileRowName = (props: {
  readonly name: string;
  readonly unsynced: UnsyncedReason | undefined;
}) =>
  props.unsynced === undefined ? (
    <FileName name={props.name} />
  ) : (
    <>
      <span className="file-tree-name">
        <FileName name={props.name} />
      </span>
      <UnsyncedMark reason={props.unsynced} />
    </>
  );

/** Each level indents by 1.25em (FileTree in docs/design-system.md). */
const indent = (depth: number) => ({
  paddingInlineStart: `calc(var(--space-2) + ${depth * 1.25}em)`,
});

type LevelProps = {
  readonly entries: readonly VaultEntry[];
  readonly depth: number;
  readonly current: NotePath | undefined;
  readonly expanded: ReadonlySet<string>;
  /** The one row in the Tab order (roving tabindex). */
  readonly tabStop: NotePath | undefined;
  readonly toggle: (path: NotePath) => void;
  /** Gives each folder's group of rows an id, for `aria-owns`. */
  readonly groupId: (path: NotePath) => string;
  /** The file being renamed, its row a box with its name. */
  readonly renaming: NotePath | undefined;
  /** Renaming `path` ends: see `RenameBox`. */
  readonly endRenaming: (path: NotePath, name: string | undefined, refocus: boolean) => void;
  /** The folder these entries are in; undefined at the top. */
  readonly parent: NotePath | undefined;
  /** Where a new folder is being named, its box first there. */
  readonly newFolder: NewFolder | undefined;
  /** Naming the new folder ends: see `RenameBox`. */
  readonly endNewFolder: (name: string | undefined, refocus: boolean) => Promise<boolean>;
  /** Opens the row's menu (右鍵選單) for `entry`. */
  readonly openMenu: (entry: VaultEntry, event: MouseEvent<HTMLElement>) => void;
  /** The folder files dragged in from the computer would be imported into, lit with what is in it. */
  readonly dropFolder: NotePath | undefined;
  /** Why each file the last sync to a folder on this computer left unsynced did not sync, by path. */
  readonly unsynced: ReadonlyMap<string, UnsyncedReason>;
};

/** The name a new folder's box starts with, all selected. */
const NEW_FOLDER_NAME = "未命名目錄";

/** A new folder being named in `in` (the root when undefined), before it is made. */
type NewFolder = { readonly in: NotePath | undefined };

const Entries = (props: LevelProps) => (
  <>
    {props.newFolder !== undefined && props.newFolder.in === props.parent && (
      <li role="none">
        <RenameBox
          name={NEW_FOLDER_NAME}
          wholeName
          fresh
          others={props.entries.map((entry) => entry.name)}
          style={indent(props.depth)}
          onEnd={props.endNewFolder}
        />
      </li>
    )}
    <EntryRows {...props} />
  </>
);

const EntryRows = (props: LevelProps) =>
  props.entries.map((entry) => {
    const shared = {
      "data-entry-path": entry.path,
      "aria-level": props.depth + 1,
      title: entry.name,
      style: indent(props.depth),
    };
    const tabIndex = entry.path === props.tabStop ? 0 : -1;
    if (entry.path === props.renaming) {
      const others = props.entries.filter((other) => other !== entry).map((other) => other.name);
      return (
        <li key={entry.path} role="none">
          <RenameBox
            name={entry.name}
            wholeName={entry.kind === "folder"}
            others={others}
            style={indent(props.depth)}
            onEnd={(name, refocus) => props.endRenaming(entry.path, name, refocus)}
          />
        </li>
      );
    }
    if (entry.kind === "folder") {
      const open = props.expanded.has(entry.path);
      return (
        <li
          key={entry.path}
          role="none"
          className={entry.path === props.dropFolder ? "file-tree-drop-target" : undefined}
        >
          <span
            {...shared}
            role="treeitem"
            className="file-tree-row"
            tabIndex={tabIndex}
            aria-expanded={open}
            aria-owns={open ? props.groupId(entry.path) : undefined}
            onClick={() => props.toggle(entry.path)}
            onContextMenu={(event) => props.openMenu(entry, event)}
          >
            {entry.name}
          </span>
          {open && (
            <ul role="group" id={props.groupId(entry.path)} className="file-tree-level">
              <Entries
                {...props}
                entries={entry.children}
                depth={props.depth + 1}
                parent={entry.path}
              />
            </ul>
          )}
        </li>
      );
    }
    const unsynced = props.unsynced.get(entry.path);
    const marked = unsynced === undefined ? undefined : "file-tree-row-marked";
    return (
      <li key={entry.path} role="none">
        {isNote(entry.path) ? (
          <Link
            {...shared}
            to="/n/$"
            params={{ _splat: entry.path }}
            role="treeitem"
            className={["file-tree-row", marked].filter(Boolean).join(" ")}
            tabIndex={tabIndex}
            aria-current={entry.path === props.current ? "page" : undefined}
            onContextMenu={(event) => props.openMenu(entry, event)}
          >
            <FileRowName name={entry.name} unsynced={unsynced} />
          </Link>
        ) : (
          // Listed so the tree shows the whole vault, but it cannot be opened
          // yet: the arrow keys stop on it, Tab never does.
          <span
            {...shared}
            role="treeitem"
            aria-disabled
            tabIndex={-1}
            className={["file-tree-row file-tree-other", marked].filter(Boolean).join(" ")}
            aria-current={entry.path === props.current ? "page" : undefined}
            onContextMenu={(event) => props.openMenu(entry, event)}
          >
            <FileRowName name={entry.name} unsynced={unsynced} />
          </span>
        )}
      </li>
    );
  });

/** What the tree shows until the vault is first listed. */
const NOTHING_LISTED: readonly VaultEntry[] = [];

/** The folders open in a vault, and the note whose folders were last opened for it. */
type Opened = {
  readonly vault: Vault;
  readonly folders: ReadonlySet<string>;
  readonly revealed: NotePath | undefined;
  /** The listing whose gone folders were last forgotten. */
  readonly checked: readonly VaultEntry[] | undefined;
};

/**
 * The file tree (目錄樹) in the sidebar, an ARIA tree: folders open and close
 * on click or with the arrow keys and are remembered for each vault; notes
 * open on click or Enter; other files are only listed. Any file or folder
 * is renamed in place, from F2 or its menu (右鍵選單), and moved to another
 * folder from its menu (搬移到…), a folder with everything in it and
 * staying open if it was. A folder is made from the menu of a folder or
 * of the blank space (新增目錄), named in place first. It shows the vault as last
 * listed (`VaultListing`); an open folder no longer in the vault is
 * forgotten then.
 */
/** How many files an import into a vault on a server sends at once. */
const SERVER_IMPORT_CONCURRENCY = 4;

/** How many 未命名 names 新增筆記 tries, each taken outside Kushi meanwhile, before it gives up. */
const NEW_NOTE_ATTEMPTS = 5;

export const FileTree = () => {
  const vault = useVault();
  const listing = useVaultListing();
  const { _splat: raw } = useParams({ strict: false });
  const current = match(parseNotePath(raw ?? ""), {
    Ok: ({ value }): NotePath | undefined => value,
    Err: () => undefined,
  });
  const listed = useSyncExternalStore(listing.subscribe, listing.tree);
  const entries = listed ?? NOTHING_LISTED;
  const [active, setActive] = useState<string | undefined>(undefined);
  const [opened, setOpened] = useState<Opened>(() => ({
    vault,
    folders: loadExpandedFolders(vault.name),
    revealed: undefined,
    checked: undefined,
  }));
  if (opened.vault !== vault) {
    setOpened({
      vault,
      folders: loadExpandedFolders(vault.name),
      revealed: undefined,
      checked: undefined,
    });
  }
  // Each listing forgets the open folders no longer in the vault.
  if (listed !== undefined && listed !== opened.checked) {
    setOpened({ ...forgetGoneFolders(opened, new Set(folderPaths(listed))), checked: listed });
  }
  // Opening a file, from the tree, an address or the sync details, opens the folders above it,
  // once: closing one of them afterwards keeps it closed.
  if (current !== undefined && current !== opened.revealed && isListed(entries, current)) {
    setOpened({
      ...opened,
      folders: new Set([...opened.folders, ...foldersAbove(current)]),
      revealed: current,
    });
  }
  const expanded = opened.folders;
  const remoteView = useRemoteStatus(vault);
  const unsynced = new Map(
    (remoteView?.unsynced ?? []).map((file): [string, UnsyncedReason] => [file.path, file.reason]),
  );
  const treeRef = useRef<HTMLUListElement>(null);
  const idPrefix = useId();
  const moveEntry = useMoveEntry();
  const notices = useNotices();
  /** Offline on a remote vault, renaming and moving wait for the connection. */
  const movingWaits = useMovingWaits();
  const newKey = useNewKeyPage();
  const [renaming, setRenaming] = useState<NotePath | undefined>(undefined);
  const [newFolder, setNewFolder] = useState<NewFolder | undefined>(undefined);
  const [menu, setMenu] = useState<MenuAt | undefined>(undefined);
  /** The entry the move dialog (搬移到…) is open for. */
  const [moving, setMoving] = useState<NotePath | undefined>(undefined);
  /** Waiting for the button's release to open the menu; aborted once the tree goes. */
  const pendingMenu = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pendingMenu.current?.abort(), []);
  /** The row to focus once it is on screen: after renaming from the keyboard. */
  const focusNext = useRef<NotePath | undefined>(undefined);
  const { clock, openNotes } = useSaving();
  const navigate = useNavigate();
  const navRef = useRef<HTMLElement>(null);
  /**
   * Where files dragged in from the computer would go, while they are over
   * the tree: a folder (undefined for the root) and how far down its row is.
   */
  const [dropAt, setDropAt] = useState<
    { readonly folder: NotePath | undefined; readonly top: number } | undefined
  >(undefined);
  /** A drop read and waiting for its confirmation, and the folder it was dropped on. */
  const [importing, setImporting] = useState<
    { readonly pending: PendingImport; readonly target: NotePath | undefined } | undefined
  >(undefined);
  const importRun = useImportRun();

  useEffect(() => {
    storeExpandedFolders(opened.vault.name, opened.folders);
  }, [opened.vault, opened.folders]);

  const toggle = (path: NotePath) =>
    setOpened((state) => {
      const folders = new Set(state.folders);
      if (!folders.delete(path)) folders.add(path);
      return { ...state, folders };
    });

  const rows = visibleRows(entries, expanded);
  const onScreen = (path: string | undefined) =>
    rows.find((row) => row.entry.path === path && canTabTo(row.entry));
  const tabStop = (onScreen(active) ?? onScreen(current) ?? rows.find((row) => canTabTo(row.entry)))
    ?.entry.path;

  const rowElement = (path: string | undefined) =>
    Array.from(treeRef.current?.querySelectorAll<HTMLElement>("[data-entry-path]") ?? []).find(
      (element) => element.dataset["entryPath"] === path,
    );

  /** Whether focus is somewhere other than the tree or nowhere (the page itself). */
  const focusMovedOn = () => {
    const focused = document.activeElement;
    return (
      focused !== null &&
      focused !== document.body &&
      !(treeRef.current?.contains(focused) ?? false)
    );
  };

  const focusRow = (path: string | undefined) => {
    const target = rowElement(path);
    target?.focus();
    target?.scrollIntoView({ block: "nearest" });
  };

  // A row to focus may only show after a listing: focus it once it does,
  // unless the person has put focus somewhere else meanwhile (the editor,
  // to go on typing), where it stays.
  useEffect(() => {
    const path = focusNext.current;
    if (path === undefined) return;
    if (focusMovedOn()) {
      focusNext.current = undefined;
      return;
    }
    if (rowElement(path) === undefined) return;
    focusNext.current = undefined;
    focusRow(path);
  });

  /** Says renaming waits for the connection, where F2 asked for it offline. */
  const sayMovingWaits = () =>
    notices.show({ key: "offline-rename", tone: "info", text: `${OFFLINE_RENAME}。` });

  const startRenaming = (path: NotePath) => {
    setMenu(undefined);
    if (movingWaits) {
      sayMovingWaits();
      return;
    }
    setRenaming(path);
  };

  /** Once `from` has moved to `to`: a folder open there stays open, with the folders in it. */
  const keepOpen = (from: NotePath, to: NotePath) => () =>
    setOpened((state) => ({ ...state, folders: movedFolders(state.folders, from, to) }));

  /**
   * Ends renaming `from`: to `name` (undefined to leave it as it is). Ended
   * from the keyboard, focus goes back to the row, under its new name.
   */
  const endRenaming = (from: NotePath, name: string | undefined, refocus: boolean) => {
    setRenaming(undefined);
    const to = name === undefined ? from : childPath(folderOf(from), name);
    // Under its new name, the row is on screen once the vault is listed again.
    if (refocus) focusNext.current = to;
    if (to === from) return;
    void moveEntry(from, to, keepOpen(from, to)).then((moved) => {
      if (moved || !refocus) return;
      focusNext.current = undefined;
      focusRow(from);
    });
  };

  /** Starts naming a new folder in `folder` (the root when undefined), which opens. */
  const startNewFolder = (folder: NotePath | undefined) => {
    setMenu(undefined);
    setRenaming(undefined);
    if (folder !== undefined) {
      setOpened((state) => ({ ...state, folders: new Set([...state.folders, folder]) }));
    }
    setNewFolder({ in: folder });
  };

  /**
   * Makes a note in `folder` (the root when undefined) under the first free
   * 未命名 name and opens it, the folders above it open, its note name to be
   * typed. A name taken outside Kushi since the vault was listed is listed
   * again and the next one tried, a few times at most. Offline on a remote
   * vault the note is made all the same (ADR 0011), but cannot be named:
   * the caret goes to its text, and a notice says why.
   */
  const startNewNote = async (folder: NotePath | undefined) => {
    setMenu(undefined);
    const tried: NotePath[] = [];
    for (let attempt = 0; attempt < NEW_NOTE_ATTEMPTS; attempt += 1) {
      const path = untitledNotePath(folder, listing.tree() ?? [], tried);
      const made = await vault.createNote(path, "");
      if (made._tag === "Err") {
        const { error } = made;
        const tryNext = match(error, {
          // Taken outside Kushi since the vault was listed: the next name is tried.
          AlreadyExists: () => true,
          FileNotFound: () => false,
          VaultAccessFailed: () => false,
        });
        if (!tryNext) {
          showNotCreated(notices, path, error);
          return;
        }
        tried.push(path);
        await listing.list();
        continue;
      }
      setOpened((state) => ({
        ...state,
        folders: new Set([...state.folders, ...foldersAbove(path)]),
      }));
      void listing.list();
      if (movingWaits) {
        openNotes.focusOnceOpen(path);
        sayMovingWaits();
      } else {
        openNotes.editNameOnceOpen(path);
      }
      void navigate({ to: "/n/$", params: { _splat: path } });
      return;
    }
    const key = "new-note-failed";
    notices.show({
      key,
      tone: "warn",
      text: "「未命名」的名稱都被佔用了，筆記沒有建立。",
      actions: [{ label: "關閉", run: () => notices.dismiss(key) }],
    });
  };

  /** Says the folder at `path` was not made, and why; it stays until closed. */
  const sayNotMade = (path: NotePath, gone: boolean) => {
    const key = `not-made:${path}`;
    const above = folderOf(path);
    const why = gone && above !== undefined ? `「${nameOf(above)}」已經不在原來的位置，` : "";
    notices.show({
      key,
      tone: "warn",
      text: `${why}「${nameOf(path)}」沒有建立。`,
      actions: [{ label: "關閉", run: () => notices.dismiss(key) }],
    });
  };

  /**
   * Ends naming the new folder: makes it under `name` (undefined to make
   * nothing), opens it and, ended from the keyboard, focuses its row. Taken
   * outside Kushi meanwhile, the vault is listed again and the box stays,
   * saying the name is taken: resolves to false then.
   */
  const endNewFolder = async (name: string | undefined, refocus: boolean): Promise<boolean> => {
    const folder = newFolder?.in;
    if (name === undefined) {
      setNewFolder(undefined);
      if (refocus) focusRow(folder ?? tabStop);
      return true;
    }
    const path = childPath(folder, name);
    const made = await vault.createFolder(path);
    const notMade = (gone: boolean) => {
      setNewFolder(undefined);
      sayNotMade(path, gone);
      if (refocus) focusRow(folder ?? tabStop);
      return true;
    };
    const ended = match(made, {
      Ok: (): boolean => {
        setNewFolder(undefined);
        if (refocus) focusNext.current = path;
        setOpened((state) => ({ ...state, folders: new Set([...state.folders, path]) }));
        return true;
      },
      Err: ({ error }) =>
        match(error, {
          // Taken outside Kushi meanwhile: the box stays, the name said taken once listed.
          AlreadyExists: () => false,
          FileNotFound: () => notMade(true),
          VaultAccessFailed: () => notMade(false),
        }),
    });
    await listing.list();
    return ended;
  };

  const startMoving = (path: NotePath) => {
    setMenu(undefined);
    if (movingWaits) {
      sayMovingWaits();
      return;
    }
    setMoving(path);
  };

  /**
   * Moves `from` into `folder` (the root when undefined). Once moved, the
   * folders above it open, so its row is on screen, and focus goes there.
   */
  const endMoving = (from: NotePath, folder: NotePath | undefined) => {
    setMoving(undefined);
    const to = childPath(folder, nameOf(from));
    void moveEntry(from, to, keepOpen(from, to)).then((moved) => {
      if (!moved) {
        focusRow(from);
        return;
      }
      focusNext.current = to;
      setOpened((state) => ({
        ...state,
        folders: new Set([...state.folders, ...foldersAbove(to)]),
      }));
    });
  };

  /**
   * The folder a drag over `element` would import into: the folder whose
   * row it is over, the folder a file's row is in, the root on blank space;
   * and how far down the nav that folder's row is, for the label.
   */
  const dropTargetAt = (element: EventTarget) => {
    const row = element instanceof Element ? element.closest("[data-entry-path]") : null;
    const path = row instanceof HTMLElement ? row.dataset["entryPath"] : undefined;
    const here = rows.find((candidate) => candidate.entry.path === path);
    const folder = here?.entry.kind === "folder" ? here.entry.path : here?.parent;
    const folderRow = folder === undefined ? undefined : rowElement(folder);
    return { folder, top: folderRow?.offsetTop ?? 0 };
  };

  /** Files dragged in from the computer, which the tree imports; not a link or text dragged about. */
  const carriesFiles = (event: DragEvent) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");

  const onDragOver = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "copy";
    const next = dropTargetAt(event.target);
    if (dropAt === undefined || next.folder !== dropAt.folder || next.top !== dropAt.top) {
      setDropAt(next);
    }
  };

  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setDropAt(undefined);
    const { folder } = dropTargetAt(event.target);
    // The entries are only there while the drop event is being handled.
    const dropped: DroppedEntry[] = Array.from(event.dataTransfer?.items ?? []).flatMap((item) => {
      const entry = item.kind === "file" ? item.webkitGetAsEntry() : null;
      return isDroppedEntry(entry) ? [entry] : [];
    });
    if (dropped.length === 0) return;
    void readDrop(vault, dropped, folder).then((read) =>
      match(read, {
        Ok: ({ value }) => setImporting({ pending: value, target: folder }),
        Err: ({ error }) =>
          notices.show({
            key: "import-unreadable",
            tone: "warn",
            text: `讀不到「${nameOf(error.path)}」，沒有匯入。`,
            actions: [{ label: "關閉", run: () => notices.dismiss("import-unreadable") }],
          }),
      }),
    );
  };

  /**
   * Imports the confirmed drop into `target` in the background, the sync
   * status telling how far it has come. The folder opens at once and the
   * tree is listed again as files come in, so what came in is on screen.
   */
  const startImport = (target: NotePath | undefined) => {
    const confirmed = importing;
    setImporting(undefined);
    if (confirmed === undefined) return;
    const at = clock.now();
    if (target !== undefined) {
      setOpened((state) => ({
        ...state,
        folders: new Set([...state.folders, ...foldersAbove(target), target]),
      }));
    }
    const source = sourceText(confirmed.pending);
    // One listing at a time while files come in; the last one comes after the import.
    let listingNow = false;
    const onProgress = (done: number, total: number) => {
      importRun.set({ source, done, total });
      if (done === 0 || listingNow) return;
      listingNow = true;
      void listing.list().finally(() => {
        listingNow = false;
      });
    };
    const remote = remoteOf(vault);
    void importInto(vault, confirmed.pending, target, at, {
      // On a server each file is a request: a few at a time.
      concurrency: remote === undefined ? 1 : SERVER_IMPORT_CONCURRENCY,
      onProgress,
      // Straight to a server, a file too large is held back before it is sent;
      // synced to a folder on this computer, it goes into the folder, and the
      // sync tells it apart.
      ...(remote !== undefined && remote.localFolder === undefined ? { limits: SIZE_LIMITS } : {}),
    }).then(async (done) => {
      await listing.list();
      importRun.set(undefined);
      notices.show(
        importNotice(done, shownFolder(vault.name, target), stampOf(at), () =>
          notices.dismiss("import-done"),
        ),
      );
    });
  };

  const menuGroupsFor = (target: MenuTarget) =>
    menuGroups(target, {
      newNote: (folder) => void startNewNote(folder),
      newFolder: startNewFolder,
      rename: startRenaming,
      move: startMoving,
      movingWaits,
      newKey,
    });

  /**
   * Opens the menu `at`. Where the menu comes on pressing (Firefox on
   * Linux), releasing the button would close it at once: it opens on
   * release instead, while `buttons` still holds the right button.
   */
  const openMenuAt = (at: MenuAt, buttons: number) => {
    pendingMenu.current?.abort();
    if ((buttons & 2) === 0) {
      setMenu(at);
      return;
    }
    const waiting = new AbortController();
    pendingMenu.current = waiting;
    addEventListener("pointerup", () => setMenu(at), {
      once: true,
      signal: waiting.signal,
    });
  };

  /**
   * The menu of the blank space, which acts on the root. With no item in
   * it, the browser's own menu comes as usual.
   */
  const onBlankContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (event.target !== navRef.current && event.target !== treeRef.current) return;
    const target: MenuTarget = { kind: "root" };
    if (menuGroupsFor(target).every((group) => group.length === 0)) return;
    event.preventDefault();
    openMenuAt({ target, x: event.clientX, y: event.clientY }, event.buttons);
  };

  // The keys of the ARIA tree pattern, and the tree's shortcuts; Enter on a note is the link's own.
  const onKeyDown = (event: KeyboardEvent) => {
    const { target } = event;
    if (!(target instanceof HTMLElement)) return;
    const focused = target.dataset["entryPath"];
    const index = rows.findIndex((row) => row.entry.path === focused);
    const here = rows[index];
    if (here === undefined) return;
    const { entry } = here;
    const isOpenFolder = entry.kind === "folder" && expanded.has(entry.path);
    const keys: Record<string, (() => void) | undefined> = {
      ArrowDown: () => focusRow(rows[index + 1]?.entry.path),
      ArrowUp: () => focusRow(rows[index - 1]?.entry.path),
      Home: () => focusRow(rows[0]?.entry.path),
      End: () => focusRow(rows.at(-1)?.entry.path),
      ArrowRight:
        entry.kind !== "folder"
          ? undefined
          : isOpenFolder
            ? () =>
                focusRow(
                  rows[index + 1]?.parent === entry.path ? rows[index + 1]?.entry.path : undefined,
                )
            : () => toggle(entry.path),
      ArrowLeft: isOpenFolder ? () => toggle(entry.path) : () => focusRow(here.parent),
      Enter: entry.kind === "folder" ? () => toggle(entry.path) : undefined,
    };
    const action = isShortcut("renameEntry", event.nativeEvent)
      ? () => startRenaming(entry.path)
      : keys[event.key];
    if (action === undefined) return;
    event.preventDefault();
    action();
  };

  return (
    <nav
      ref={navRef}
      className="file-tree"
      aria-label="目錄樹"
      data-drop-target={dropAt !== undefined && dropAt.folder === undefined ? "" : undefined}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        const { relatedTarget } = event;
        const stillIn = relatedTarget instanceof Node && navRef.current?.contains(relatedTarget);
        if (stillIn !== true) setDropAt(undefined);
      }}
      onDrop={onDrop}
      onContextMenu={onBlankContextMenu}
    >
      <ul
        ref={treeRef}
        role="tree"
        aria-label="目錄樹"
        className="file-tree-level"
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          // The Tab stop stays on the last folder or note focused.
          if (!(event.target instanceof HTMLElement)) return;
          const path = event.target.dataset["entryPath"];
          if (onScreen(path) !== undefined) setActive(path);
        }}
      >
        <Entries
          entries={entries}
          depth={0}
          current={current}
          expanded={expanded}
          tabStop={tabStop}
          toggle={toggle}
          groupId={(path) => `${idPrefix}-${rows.findIndex((row) => row.entry.path === path)}`}
          renaming={renaming}
          endRenaming={endRenaming}
          parent={undefined}
          newFolder={newFolder}
          endNewFolder={endNewFolder}
          dropFolder={dropAt?.folder}
          unsynced={unsynced}
          openMenu={(entry, event) => {
            event.preventDefault();
            const from = event.currentTarget.getBoundingClientRect();
            // From the keyboard (the menu key, Shift+F10) there is no pointer: open below the row.
            const byPointer = event.button === 2;
            openMenuAt(
              {
                target: { kind: entry.kind === "folder" ? "folder" : "file", path: entry.path },
                x: byPointer ? event.clientX : from.left + from.width / 2,
                y: byPointer ? event.clientY : from.bottom,
              },
              event.buttons,
            );
          }}
        />
      </ul>
      {dropAt !== undefined && (
        <span className="file-tree-drop-label" style={{ insetBlockStart: dropAt.top }}>
          匯入到「{dropAt.folder === undefined ? vault.name : nameOf(dropAt.folder)}」
        </span>
      )}
      <ImportDialog
        pending={importing?.pending}
        target={importing?.target}
        vaultName={vault.name}
        entries={entries}
        onImport={startImport}
        onClose={() => setImporting(undefined)}
      />
      <EntryMenu
        at={menu}
        groups={menu === undefined ? [] : menuGroupsFor(menu.target)}
        onClose={(target) => {
          setMenu(undefined);
          focusRow(target.kind === "root" ? tabStop : target.path);
        }}
      />
      <MoveDialog
        moving={moving}
        entries={entries}
        onMove={endMoving}
        onClose={(path) => {
          setMoving(undefined);
          focusRow(path);
        }}
      />
    </nav>
  );
};
