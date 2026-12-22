import { Link, useParams } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  childPath,
  folderOf,
  folderAt,
  foldersAbove,
  isNote,
  isWithin,
  nameOf,
  type NotePath,
  parseNotePath,
  type VaultEntry,
} from "@kushi/core/core/vault/index.ts";
import { isShortcut } from "../../editor/view/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import type { UnsyncedReason } from "@kushi/core/sync/index.ts";
import { reasonLabel } from "../shell/sync-state.ts";
import { EntryMenu, type MenuAt, type MenuTarget } from "./entry-menu.tsx";
import { menuGroups } from "./menu-items.ts";
import { DeleteDialog } from "./delete-dialog.tsx";
import { aboutFile, aboutFolder, type DeleteQuestion } from "./delete-question.ts";
import { type DeleteTarget, type Trash, useDeleteEntry, useTrash } from "./deleting.ts";
import { DropLabel, type DropPlace, useDropTarget } from "./drop-import.tsx";
import { FileName } from "./file-name.tsx";
import type { ExpandedFolders } from "./expanded-folders.ts";
import { MoveEntryDialog } from "./move-dialog.tsx";
import { useMoveEntry } from "./moving.ts";
import { showClosableWarning, useNotices } from "../notice/notices.ts";
import { useNewNote } from "./new-note.ts";
import { renamingOff, showRenamingOff, useNewKeyPage, useRemoteStatus } from "./remote-status.ts";
import { RenameBox } from "./rename-box.tsx";
import { useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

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
          naming="new"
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

/** What the shell does to the file tree from outside it. */
export type FileTreeHandle = {
  /** Focuses the row of `path`, scrolled into view; its folders above are open by now. */
  readonly focusRow: (path: NotePath) => void;
};

/** What the tree shows until the vault is first listed. */
const NOTHING_LISTED: readonly VaultEntry[] = [];

/**
 * The file tree (目錄樹) in the sidebar, an ARIA tree: folders open and close
 * on click or with the arrow keys and are remembered for each vault; notes
 * open on click or Enter; other files are only listed. Any file or folder
 * is renamed in place, from F2 or its menu (右鍵選單), and moved to another
 * folder from its menu (搬移到…), a folder with everything in it and
 * staying open if it was. Either is deleted from its menu or with Delete
 * (⌘⌫ on Apple platforms), once confirmed, a folder with everything in it.
 * A folder is made from the menu of a folder or of the blank space
 * (新增目錄), named in place first. It shows the vault as last listed
 * (`VaultListing`), with the `folders` open that the shell keeps while the
 * note list shows instead (`useExpandedFolders`).
 */
export const FileTree = (props: {
  readonly ref?: Ref<FileTreeHandle>;
  readonly folders: ExpandedFolders;
  /** `from`, a file or a folder, moved to `to` from the tree, even if it no longer shows by then. */
  readonly onMoved: (from: NotePath, to: NotePath) => void;
}) => {
  const { expanded, toggle, expand, moved: foldersMoved } = props.folders;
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
  const remoteView = useRemoteStatus(vault);
  const unsynced = new Map(
    (remoteView?.unsynced ?? []).map((file): [string, UnsyncedReason] => [file.path, file.reason]),
  );
  const treeRef = useRef<HTMLUListElement>(null);
  const idPrefix = useId();
  const moveEntry = useMoveEntry();
  const newNote = useNewNote(vault);
  const notices = useNotices();
  const newKey = useNewKeyPage();
  const [renaming, setRenaming] = useState<NotePath | undefined>(undefined);
  const [newFolder, setNewFolder] = useState<NewFolder | undefined>(undefined);
  const [menu, setMenu] = useState<MenuAt | undefined>(undefined);
  /** Waiting for the button's release to open the menu; aborted once the tree goes. */
  const pendingMenu = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pendingMenu.current?.abort(), []);
  /** The row to focus once it is on screen: after renaming from the keyboard. */
  const focusNext = useRef<NotePath | undefined>(undefined);
  const navRef = useRef<HTMLElement>(null);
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
  useImperativeHandle(props.ref, () => ({ focusRow }));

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

  const startRenaming = (path: NotePath) => {
    setMenu(undefined);
    const off = renamingOff(remoteView, path);
    if (off !== undefined) {
      showRenamingOff(notices, off);
      return;
    }
    setRenaming(path);
  };

  /**
   * Once `from` has moved to `to`: a folder open there stays open, with the
   * folders in it, and the shell is told, for what it keeps by path.
   */
  const followMove = (from: NotePath, to: NotePath) => {
    foldersMoved(from, to);
    props.onMoved(from, to);
  };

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
    void moveEntry(from, to, () => followMove(from, to)).then((moved) => {
      if (moved || !refocus) return;
      focusNext.current = undefined;
      focusRow(from);
    });
  };

  /** Starts naming a new folder in `folder` (the root when undefined), which opens. */
  const startNewFolder = (folder: NotePath | undefined) => {
    setMenu(undefined);
    setRenaming(undefined);
    if (folder !== undefined) expand([folder]);
    setNewFolder({ in: folder });
  };

  /** 新增筆記 in `folder` (the root when undefined), the folders above the note open. */
  const startNewNote = (folder: NotePath | undefined) => {
    setMenu(undefined);
    void newNote(folder, (path) => expand(foldersAbove(path)));
  };

  /** Says the folder at `path` was not made, and why; it stays until closed. */
  const sayNotMade = (path: NotePath, gone: boolean) => {
    const above = folderOf(path);
    const why = gone && above !== undefined ? `「${nameOf(above)}」已經不在原來的位置，` : "";
    showClosableWarning(notices, `not-made:${path}`, `${why}「${nameOf(path)}」沒有建立。`);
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
        expand([path]);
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

  /** The entry the move dialog (搬移到…) is open for. */
  const [moving, setMoving] = useState<NotePath | undefined>(undefined);

  /**
   * Once `from` has moved to `to` (搬移到…): a folder open there stays open,
   * the folders above it open, so its row is on screen, and focus goes there.
   */
  const revealMoved = (from: NotePath, to: NotePath) => {
    followMove(from, to);
    focusNext.current = to;
    expand(foldersAbove(to));
  };

  const startMoving = (path: NotePath) => {
    setMenu(undefined);
    const off = renamingOff(remoteView, path);
    if (off !== undefined) {
      showRenamingOff(notices, off);
      return;
    }
    setMoving(path);
  };

  const trash = useTrash();
  const deleteEntry = useDeleteEntry();
  /** What the dialog asks about before deleting it, as it was when the dialog opened. */
  const [deleting, setDeleting] = useState<
    { readonly target: DeleteTarget; readonly question: DeleteQuestion } | undefined
  >(undefined);

  const startDeleting = (path: NotePath) => {
    setMenu(undefined);
    const folder = folderAt(entries, path);
    setDeleting(
      folder === undefined
        ? { target: { kind: "file", path }, question: aboutFile(path) }
        : { target: { kind: "folder", path }, question: aboutFolder(folder) },
    );
  };

  /**
   * Ends the dialog about `target`, focus back on its row. Confirmed
   * (`confirmed`, the trash it goes to), deletes it; once it is off the
   * tree, focus goes to the row after it and what is in it, or before it
   * when there is none.
   */
  const endDeleting = (target: DeleteTarget, confirmed: Trash | undefined) => {
    setDeleting(undefined);
    focusRow(target.path);
    if (confirmed === undefined) return;
    const index = rows.findIndex((row) => row.entry.path === target.path);
    const after = rows.slice(index).find((row) => !isWithin(row.entry.path, target.path));
    const next = after ?? rows[index - 1];
    void deleteEntry(confirmed, target, () => {
      focusNext.current = next?.entry.path;
    });
  };

  /**
   * The folder a drag over `element` would import into: the folder whose
   * row it is over, the folder a file's row is in, the root on blank space;
   * and how far down the nav that folder's row is, for the label.
   */
  const dropPlaceAt = (element: EventTarget): DropPlace => {
    const row = element instanceof Element ? element.closest("[data-entry-path]") : null;
    const path = row instanceof HTMLElement ? row.dataset["entryPath"] : undefined;
    const here = rows.find((candidate) => candidate.entry.path === path);
    const folder = here?.entry.kind === "folder" ? here.entry.path : here?.parent;
    const folderRow = folder === undefined ? undefined : rowElement(folder);
    return { folder, top: folderRow?.offsetTop ?? 0 };
  };

  /** The folder an import goes into opens at once, so what comes in is on screen. */
  const openImported = (target: NotePath | undefined) => {
    if (target === undefined) return;
    expand([...foldersAbove(target), target]);
  };
  const { dropAt, handlers } = useDropTarget({ placeAt: dropPlaceAt, onImport: openImported });

  const menuGroupsFor = (target: MenuTarget) =>
    menuGroups(target, {
      newNote: startNewNote,
      newFolder: startNewFolder,
      rename: startRenaming,
      move: startMoving,
      deleteEntry: startDeleting,
      renamingOff: renamingOff(remoteView, target.kind === "root" ? undefined : target.path),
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
    const shortcut = isShortcut("renameEntry", event.nativeEvent)
      ? () => startRenaming(entry.path)
      : isShortcut("deleteEntry", event.nativeEvent)
        ? () => startDeleting(entry.path)
        : undefined;
    const action = shortcut ?? keys[event.key];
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
      {...handlers}
      onContextMenu={onBlankContextMenu}
    >
      {dropAt !== undefined && <DropLabel at={dropAt} />}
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
      <EntryMenu
        at={menu}
        groups={menu === undefined ? [] : menuGroupsFor(menu.target)}
        onClose={(target) => {
          setMenu(undefined);
          focusRow(target.kind === "root" ? tabStop : target.path);
        }}
      />
      <MoveEntryDialog
        moving={moving}
        onEnd={() => setMoving(undefined)}
        onMoved={revealMoved}
        // Back on its row, where 搬移到… started.
        onNotMoved={focusRow}
        onClose={focusRow}
      />
      {deleting !== undefined && (
        <DeleteDialog
          question={deleting.question}
          explanation={trash.explanation}
          onDelete={() => endDeleting(deleting.target, trash)}
          onCancel={() => endDeleting(deleting.target, undefined)}
        />
      )}
    </nav>
  );
};
