import { useMatch, useParams } from "@tanstack/react-router";
import {
  type FocusEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  foldersAbove,
  isInDotEntry,
  nameOf,
  type NotePath,
  parseNotePath,
  splitExtension,
} from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { useVault } from "../vault/vault-context.ts";
import { useVaultListing } from "../vault/vault-listing.ts";
import { FolderMenu } from "./folder-menu.tsx";
import { itemsIn } from "./menu.ts";

/**
 * A folder in the breadcrumb: a button and the menu it opens, with what is
 * in the folder. As with every menu button, a click opens the menu with the
 * focus left on the button; Enter, Space or ↓ go into it. A folder no
 * longer in the vault opens none, and closes the one open.
 */
const BreadcrumbFolder = (props: {
  readonly folder: NotePath;
  /** The note open now. */
  readonly current: NotePath;
  readonly onBrowse: (folder: NotePath) => void;
}) => {
  const name = nameOf(props.folder);
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const byPointer = useRef(false);
  const listing = useVaultListing();
  const folders = useSyncExternalStore(listing.subscribeNoteListFiles, listing.folders);
  const gone = folders !== undefined && !folders.includes(props.folder);
  useLayoutEffect(() => {
    if (!open || !gone) return;
    menu.current?.hidePopover();
    // The item that had the focus is gone with the folder.
    if (document.activeElement === document.body) button.current?.focus();
  }, [open, gone]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="breadcrumb-folder"
        aria-label={`打開${name}的選單`}
        aria-haspopup="menu"
        aria-expanded={open}
        commandfor={menuId}
        command="toggle-popover"
        onClick={(event) => {
          // A click made by a key counts no presses.
          byPointer.current = event.detail > 0;
        }}
        onKeyDown={(event) => {
          const composing = isCompositionEvent(event.nativeEvent);
          if (event.key !== "ArrowDown" && !composing) return;
          event.preventDefault();
          if (composing) return;
          byPointer.current = false;
          if (open) itemsIn(menu.current)[0]?.focus();
          else menu.current?.showPopover({ source: event.currentTarget });
        }}
      >
        {name}
      </button>
      <div
        id={menuId}
        ref={menu}
        className="menu folder-menu"
        popover="auto"
        // Or the breadcrumb's own would show over the menu.
        title=""
        // Listed by the time it is on screen; taken away only once it is
        // closed, for the focus in it to go back to the button.
        onBeforeToggle={(event) => {
          if (event.newState !== "open") return;
          if (gone) event.preventDefault();
          else setOpen(true);
        }}
        onToggle={(event) => {
          if (event.newState === "closed") setOpen(false);
          else if (!byPointer.current) itemsIn(menu.current)[0]?.focus();
        }}
      >
        {open && (
          <FolderMenu
            folder={props.folder}
            current={props.current}
            onChoose={() => menu.current?.hidePopover()}
            onBrowse={(folder) => {
              // Closing gives the focus back to the button, so it comes first.
              menu.current?.hidePopover();
              props.onBrowse(folder);
            }}
          />
        )}
      </div>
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
  const [stem, extension] = splitExtension(nameOf(path));
  return (
    // The role is said again for Safari, which drops it from a list drawn without bullets.
    <ol ref={list} role="list" className="breadcrumb-path" title={path} onBlur={onBlur}>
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
        <span className="breadcrumb-name">{stem}</span>
        <span className="breadcrumb-extension">{extension}</span>
      </li>
    </ol>
  );
};

/**
 * Where the open note is (AppShell in docs/design-system.md): its folders,
 * each a button for a menu of what is in it (only text in a dot folder, which
 * is never listed), then its name, which is only text. Before a note is
 * picked, the vault's name; on the activity log, 活動紀錄.
 */
export const Breadcrumb = (props: {
  /** The rest of what is in a folder is wanted: shows it in the file tree. */
  readonly onBrowse: (folder: NotePath) => void;
}) => {
  const vault = useVault();
  const { _splat: raw } = useParams({ strict: false });
  const onActivity = useMatch({ from: "/activity", shouldThrow: false }) !== undefined;
  if (onActivity) return <p className="breadcrumb">活動紀錄</p>;
  const path = match(parseNotePath(raw ?? ""), {
    Ok: ({ value }): NotePath | undefined => value,
    Err: () => undefined,
  });
  if (path === undefined) return <p className="breadcrumb">{vault.name}</p>;
  return (
    <nav className="breadcrumb" aria-label="麵包屑">
      <PathToNote path={path} onBrowse={props.onBrowse} />
    </nav>
  );
};
