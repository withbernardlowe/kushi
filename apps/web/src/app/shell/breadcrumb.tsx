import { useMatch } from "@tanstack/react-router";
import {
  type FocusEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  foldersAbove,
  folderOf,
  isInDotEntry,
  nameOf,
  type NotePath,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import { ChevronDownIcon } from "../icons.tsx";
import { spacedPath } from "../vault/spaced-path.ts";
import { useVault } from "../vault/vault-context.ts";
import { useVaultListing } from "../vault/vault-listing.ts";
import { useFileAddress } from "./addresses.ts";
import { BottomSheet } from "./bottom-sheet.tsx";
import { FolderMenu } from "./folder-menu.tsx";
import { useMenuButton } from "./use-menu-button.ts";
import { useSheetButton } from "./use-sheet-button.ts";

/**
 * A folder in the breadcrumb: a button and the menu it opens, with what is
 * in the folder, a Bottom Sheet in the phone layout. A folder no longer in
 * the vault opens none, and closes the one open.
 */
const BreadcrumbFolder = (props: {
  readonly folder: NotePath;
  /** The note open now. */
  readonly current: NotePath;
  readonly onBrowse: (folder: NotePath) => void;
  /** What the button shows; the folder's name when left out. */
  readonly children?: ReactNode;
}) => {
  const name = nameOf(props.folder);
  const listing = useVaultListing();
  const folders = useSyncExternalStore(listing.subscribeNoteListFiles, listing.folders);
  const gone = folders !== undefined && !folders.includes(props.folder);
  const { open, close, buttonProps, menuProps } = useMenuButton({ canOpen: !gone });
  const { inSheet, sheetOpen, button, sheetButtonProps, sheetProps } = useSheetButton();
  const closeSheet = sheetProps.onClose;
  useLayoutEffect(() => {
    if (!gone || !(open || sheetOpen)) return;
    close();
    closeSheet();
    // The item that had the focus is gone with the folder.
    if (document.activeElement === document.body) button.current?.focus();
  });
  /** What is in the folder; `closeMenu` closes what it is shown in, the focus back on the button. */
  const menu = (closeMenu: () => void) => (
    <FolderMenu
      folder={props.folder}
      current={props.current}
      inSheet={inSheet}
      onChoose={closeMenu}
      onBrowse={(folder) => {
        // Closing gives the focus back to the button, so it comes first.
        closeMenu();
        props.onBrowse(folder);
      }}
    />
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        className="breadcrumb-folder"
        aria-label={`打開${name}的選單`}
        {...(inSheet ? sheetButtonProps : buttonProps)}
      >
        {props.children ?? name}
      </button>
      {/* The empty title, or the breadcrumb's own would show over the menu. */}
      {inSheet ? (
        <span title="">
          {sheetOpen && !gone && (
            <BottomSheet {...sheetProps} label={`${name}的選單`}>
              {menu}
            </BottomSheet>
          )}
        </span>
      ) : (
        <div {...menuProps} className="menu folder-menu" title="">
          {open && menu(close)}
        </div>
      )}
    </>
  );
};

/**
 * The folder above `to` in the place `folder` had above `from`, counted from
 * the note up, as a folder moved takes along what is below it; the outermost
 * when `to` has no folder that far up. Undefined for a note at the root.
 */
const inPlaceOf = (folder: NotePath, from: NotePath, to: NotePath): NotePath | undefined => {
  const before = foldersAbove(from);
  const after = foldersAbove(to);
  return after.at(before.indexOf(folder) - before.length) ?? after[0];
};

/** The folders above the note at `path`, each a button unless in a dot folder, then its name. */
const PathToNote = (props: {
  readonly path: NotePath;
  readonly nameGone: boolean;
  readonly onBrowse: (folder: NotePath) => void;
}) => {
  const { path } = props;
  const list = useRef<HTMLOListElement>(null);
  /** The folder with the focus on it or in its menu, or that had it when it was taken away. */
  const focused = useRef<NotePath | undefined>(undefined);
  const drawn = useRef(path);
  // A folder above the note renamed or moved in Kushi: its button and menu
  // are made again for the new path, which leaves the focus on the page's body.
  useLayoutEffect(() => {
    const from = drawn.current;
    drawn.current = path;
    const had = focused.current;
    const folders = foldersAbove(path);
    if (had === undefined || from === path || folders.includes(had)) return;
    focused.current = undefined;
    // Moving a folder leaves the note's name as it was; with another, another note was opened.
    if (nameOf(from) !== nameOf(path) || document.activeElement !== document.body) return;
    const next = inPlaceOf(had, from, path);
    if (next === undefined) return;
    list.current?.children[folders.indexOf(next)]?.querySelector("button")?.focus();
  }, [path]);
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    const { currentTarget, relatedTarget, target } = event;
    // The window losing the focus leaves it on the folder; a menu opened from one is in the path too.
    if (document.activeElement === target || currentTarget.contains(relatedTarget)) return;
    focused.current = undefined;
    // Tabbing to a folder cut off scrolls it into view; now the path starts at its start again.
    currentTarget.scrollLeft = 0;
  };
  return (
    // The role is said again for Safari, which drops it from a list drawn without bullets.
    <ol
      ref={list}
      role="list"
      className="breadcrumb-path"
      data-note-name={props.nameGone ? "shown" : "screen-reader-only"}
      title={path}
      onBlur={onBlur}
    >
      {foldersAbove(path).map((folder) => (
        <li
          key={folder}
          onFocus={() => {
            focused.current = folder;
          }}
        >
          {isInDotEntry(folder) ? (
            // Never listed, so a menu would have nothing to show.
            <span className="breadcrumb-dot-folder">{nameOf(folder)}</span>
          ) : (
            <BreadcrumbFolder folder={folder} current={path} onBrowse={props.onBrowse} />
          )}
          <span className="breadcrumb-separator" aria-hidden="true">
            {" / "}
          </span>
        </li>
      ))}
      <li aria-current="page">
        <span className="breadcrumb-name">{withoutNoteExtension(nameOf(path))}</span>
      </li>
    </ol>
  );
};

/**
 * The folder the open note is in, in the middle of the note page's top bar
 * (MobileShell in docs/design-system.md): one button with its whole path,
 * cut from the outermost folder, for the same menu the breadcrumb's folders
 * open. The note's own name is right below, so it is not said here. For a
 * note at the root, and any other page, the vault's name; on the task page,
 * 任務, which its heading says to a screen reader.
 */
export const NotePlace = (props: { readonly onBrowse: (folder: NotePath) => void }) => {
  const vault = useVault();
  const onTasks = useMatch({ from: "/tasks", shouldThrow: false }) !== undefined;
  const path = useFileAddress();
  const folder = path === undefined ? undefined : folderOf(path);
  if (onTasks) {
    return (
      <p className="folder-page-title" aria-hidden="true">
        任務
      </p>
    );
  }
  if (path === undefined || folder === undefined) return <p className="note-place">{vault.name}</p>;
  const above = folderOf(folder);
  const shown = (
    <>
      {above !== undefined && <span className="note-place-above">{spacedPath(above)}</span>}
      {above !== undefined && <span className="note-place-separator">{" / "}</span>}
      <span className="note-place-folder">{nameOf(folder)}</span>
    </>
  );
  // Never listed, so a menu would have nothing to show.
  if (isInDotEntry(folder)) return <p className="note-place">{shown}</p>;
  return (
    <div className="note-place">
      <BreadcrumbFolder key={folder} folder={folder} current={path} onBrowse={props.onBrowse}>
        {shown}
        <ChevronDownIcon />
      </BreadcrumbFolder>
    </div>
  );
};

/**
 * Where the open note is (AppShell in docs/design-system.md): its folders,
 * each a button for a menu of what is in it (only text in a dot folder, which
 * is never listed), then its name, which is only text, drawn only once the
 * page no longer shows it, but always said to a screen reader. Before a note is
 * picked, or at a folder's address, the vault's name; on the activity log, 活動紀錄, and on the task page, 任務.
 */
export const Breadcrumb = (props: {
  /** The page does not show the note's name now (`PageScroll`). */
  readonly nameGone: boolean;
  /** The rest of what is in a folder is wanted: shows it in the file tree. */
  readonly onBrowse: (folder: NotePath) => void;
}) => {
  const vault = useVault();
  const path = useFileAddress();
  const onActivity = useMatch({ from: "/activity", shouldThrow: false }) !== undefined;
  const onTasks = useMatch({ from: "/tasks", shouldThrow: false }) !== undefined;
  if (onActivity) return <p className="breadcrumb">活動紀錄</p>;
  if (onTasks) return <p className="breadcrumb">任務</p>;
  if (path === undefined) return <p className="breadcrumb">{vault.name}</p>;
  return (
    <nav className="breadcrumb" aria-label="麵包屑">
      <PathToNote path={path} nameGone={props.nameGone} onBrowse={props.onBrowse} />
    </nav>
  );
};
