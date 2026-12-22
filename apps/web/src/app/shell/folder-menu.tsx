import { Link } from "@tanstack/react-router";
import { useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { folderContents } from "@kushi/core/core/note-list/index.ts";
import { nameOf, type NotePath } from "@kushi/core/core/vault/index.ts";
import { FileName } from "../vault/file-name.tsx";
import { useVaultListing } from "../vault/vault-listing.ts";
import { itemsIn, moveFocus } from "./menu.ts";

/**
 * What the menu of a folder in the breadcrumb shows (Menu in
 * docs/design-system.md): what is right in `folder`, under a line saying so:
 * its folders, its notes, last modified first, then its other files, which
 * cannot be opened. It follows the vault as it is listed again. Rendered
 * only while the menu is open.
 */
export const FolderMenu = (props: {
  readonly folder: NotePath;
  /** The note open now. */
  readonly current: NotePath;
  /** A note was chosen; its link opens it. */
  readonly onChoose: () => void;
}) => {
  const { folder } = props;
  const listing = useVaultListing();
  const files = useSyncExternalStore(listing.subscribeNoteListFiles, listing.noteListFiles);
  const folders = useSyncExternalStore(listing.subscribeNoteListFiles, listing.folders);
  const captionId = useId();
  const contents =
    files === undefined || folders === undefined
      ? undefined
      : folderContents({ files, folders, folder });
  const menu = useRef<HTMLDivElement>(null);
  /** The item that has the focus, or had it when it was taken away. */
  const focused = useRef<Element | undefined>(undefined);
  // An item taken away leaves the focus on the page's body.
  useLayoutEffect(() => {
    if (focused.current === undefined || focused.current.isConnected) return;
    focused.current = undefined;
    if (document.activeElement === document.body) itemsIn(menu.current)[0]?.focus();
  });
  return (
    <>
      <p id={captionId} className="folder-menu-caption">
        {nameOf(folder)}裡
      </p>
      <div
        ref={menu}
        focusgroup="menu nomemory"
        role="menu"
        aria-labelledby={captionId}
        onKeyDown={moveFocus}
        onFocus={(event) => {
          focused.current = event.target;
        }}
        onBlur={(event) => {
          // The window losing the focus leaves it on the item.
          if (document.activeElement !== event.target) focused.current = undefined;
        }}
      >
        {contents?.subfolders.map((subfolder) => (
          <button
            key={subfolder.folder}
            type="button"
            className="menu-item"
            role="menuitem"
            title={subfolder.name}
          >
            <span className="folder-menu-mark" aria-hidden="true">
              ▸
            </span>
            {subfolder.name}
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
      </div>
    </>
  );
};
