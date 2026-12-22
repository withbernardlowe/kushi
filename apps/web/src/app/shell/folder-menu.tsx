import { Link } from "@tanstack/react-router";
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type FolderContents, folderContents } from "@kushi/core/core/note-list/index.ts";
import { folderOf, foldersTo, nameOf, type NotePath } from "@kushi/core/core/vault/index.ts";
import { FileName } from "../vault/file-name.tsx";
import { useVaultListing } from "../vault/vault-listing.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { itemsIn, moveFocus } from "./menu.ts";
import { BackIcon } from "./sidebar-entries.tsx";

/** The most notes and other files the menu lists; folders do not count. */
const MOST_FILES = 30;

/** `folder`, or the nearest above it still in the vault, no further up than `top`. */
const nearestThere = (
  folder: NotePath,
  top: NotePath,
  folders: readonly NotePath[] | undefined,
): NotePath => {
  if (folder === top || folders === undefined || folders.includes(folder)) return folder;
  return nearestThere(folderOf(folder) ?? top, top, folders);
};

/**
 * What the menu of a folder in the breadcrumb shows (Menu in
 * docs/design-system.md): what is right in `folder`, under a line saying so:
 * its folders, its notes, last modified first, then its other files, which
 * cannot be opened. With more files than it lists, a last row says how many
 * and goes on to the file tree. A folder chosen takes the place of the one
 * shown, and the line at the top then goes back up, as ← does, as far as
 * `folder`. It follows the vault as it is listed again. Rendered only while
 * the menu is open, so it always opens at `folder`.
 *
 * In a Bottom Sheet (the phone layout) the line at the top goes up past
 * `folder`, as far as the outermost: the sheet covers the breadcrumb, whose
 * other folders have menus of their own on a computer.
 */
export const FolderMenu = (props: {
  readonly folder: NotePath;
  /** The note open now. */
  readonly current: NotePath;
  /** Whether it is in a Bottom Sheet, not in a popover. */
  readonly inSheet: boolean;
  /** A note was chosen; its link opens it. */
  readonly onChoose: () => void;
  /** The last row was chosen: the rest of the files in `folder`, the one listed, are wanted. */
  readonly onBrowse: (folder: NotePath) => void;
}) => {
  /** The folder shown, and the one in it just gone up from. */
  const [{ folder, from }, setShown] = useState<{
    readonly folder: NotePath;
    readonly from?: NotePath;
  }>({ folder: props.folder });
  /** As far up as it goes. */
  const top = (props.inSheet ? foldersTo(props.folder)[0] : undefined) ?? props.folder;
  /** Where going up leads. */
  const parent = folder === top ? undefined : folderOf(folder);
  const listing = useVaultListing();
  const files = useSyncExternalStore(listing.subscribeNoteListFiles, listing.noteListFiles);
  const folders = useSyncExternalStore(listing.subscribeNoteListFiles, listing.folders);
  // Gone from the vault, it gives way to the nearest level still there. Set,
  // not worked out each time: the menu does not go down again by itself.
  const there = nearestThere(folder, top, folders);
  if (there !== folder) setShown({ folder: there });
  const captionId = useId();
  const emptyId = useId();
  const contents =
    files === undefined || folders === undefined
      ? undefined
      : folderContents({ files, folders, folder, limit: MOST_FILES });
  const left = contents === undefined ? undefined : leftOutLabel(contents.leftOut);
  const empty =
    contents !== undefined &&
    contents.subfolders.length + contents.notes.length + contents.otherFiles.length === 0;
  const menu = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const fromItem = useRef<HTMLButtonElement>(null);
  /** The first of what is in the folder; in an empty one, the line that goes back up. */
  const firstItem = () =>
    itemsIn(menu.current).find((item) => item !== back.current) ?? back.current;
  /** The item that has the focus, or had it when it was taken away. */
  const focused = useRef<Element | undefined>(undefined);
  /** Another folder was asked for, and the focus is to go into it. */
  const moving = useRef(false);
  const show = (next: { readonly folder: NotePath; readonly from?: NotePath }) => {
    moving.current = true;
    setShown(next);
  };
  const goUp = () => {
    if (parent !== undefined) show({ folder: parent, from: folder });
  };
  const drawn = useRef(folder);
  useLayoutEffect(() => {
    if (drawn.current === folder) return;
    drawn.current = folder;
    // The popover or the sheet, right around the menu, is what scrolls.
    menu.current?.parentElement?.scrollTo(0, 0);
    if (!moving.current) return;
    moving.current = false;
    (fromItem.current ?? firstItem())?.focus();
  });
  // An item taken away leaves the focus on the page's body.
  useLayoutEffect(() => {
    if (focused.current === undefined || focused.current.isConnected) return;
    focused.current = undefined;
    if (document.activeElement === document.body) firstItem()?.focus();
  });
  return (
    <>
      {parent === undefined && (
        <p id={captionId} className="folder-menu-caption">
          {nameOf(folder)}裡
        </p>
      )}
      <div
        ref={menu}
        focusgroup="menu nomemory"
        role="menu"
        aria-labelledby={captionId}
        onKeyDown={(event) => {
          moveFocus(event);
          if (event.key !== "ArrowLeft" || isCompositionEvent(event.nativeEvent)) return;
          // With a modifier it is the browser's: ⌘← and Alt+← go back a page.
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          goUp();
        }}
        onFocus={(event) => {
          focused.current = event.target;
        }}
        onBlur={(event) => {
          // The window losing the focus leaves it on the item.
          if (document.activeElement !== event.target) focused.current = undefined;
        }}
      >
        {parent !== undefined && (
          <button
            ref={back}
            type="button"
            className="menu-item folder-menu-caption"
            role="menuitem"
            aria-describedby={empty ? emptyId : undefined}
            aria-label={`${nameOf(folder)}裡，退回${nameOf(parent)}`}
            onClick={goUp}
          >
            {props.inSheet ? (
              <BackIcon />
            ) : (
              <span className="folder-menu-mark" aria-hidden="true">
                ‹
              </span>
            )}
            <span id={captionId}>{nameOf(folder)}裡</span>
          </button>
        )}
        {contents?.subfolders.map((subfolder) => (
          <button
            key={subfolder.folder}
            ref={subfolder.folder === from ? fromItem : undefined}
            type="button"
            className="menu-item"
            role="menuitem"
            title={subfolder.name}
            onClick={() => show({ folder: subfolder.folder })}
          >
            {props.inSheet ? (
              <>
                <FolderIcon />
                <span className="folder-menu-name">{subfolder.name}</span>
                <DownIcon />
              </>
            ) : (
              <>
                <span className="folder-menu-mark" aria-hidden="true">
                  ▸
                </span>
                {subfolder.name}
              </>
            )}
          </button>
        ))}
        {contents?.notes.map((note) => (
          <Link
            key={note}
            to="/n/$"
            params={{ _splat: note }}
            className="menu-item"
            role="menuitem"
            title={nameOf(note)}
            aria-current={note === props.current ? "page" : undefined}
            onClick={props.onChoose}
          >
            <FileName name={nameOf(note)} />
          </Link>
        ))}
        {contents?.otherFiles.map((file) => (
          // Listed so the menu shows the whole folder; still focusable, as every item that is off.
          <button
            key={file}
            type="button"
            className="menu-item"
            role="menuitem"
            title={nameOf(file)}
            aria-disabled
          >
            <FileName name={nameOf(file)} />
          </button>
        ))}
        {left !== undefined && (
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => props.onBrowse(folder)}
          >
            {left}
          </button>
        )}
      </div>
      {empty && (
        <p id={emptyId} className="folder-menu-empty">
          這裡是空的。
        </p>
      )}
    </>
  );
};

/** What the last row says of the files the menu does not list; undefined when it lists them all. */
const leftOutLabel = ({ notes, otherFiles }: FolderContents["leftOut"]): string | undefined => {
  if (otherFiles > 0) return `還有 ${notes + otherFiles} 個檔案`;
  return notes > 0 ? `還有 ${notes} 篇` : undefined;
};

/** A folder, before its name in the Bottom Sheet (Icons in docs/design-system.md). */
const FolderIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path d="M2 12.5v-9h4L7.5 5.5H14v7z" strokeWidth="1.25" strokeLinejoin="round" />
  </svg>
);

/** ›, after the name of a folder that can be gone down into (Icons in docs/design-system.md). */
const DownIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="m6 3.5 4.5 4.5L6 12.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
