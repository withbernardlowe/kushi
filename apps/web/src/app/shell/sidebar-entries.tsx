import type { Ref } from "react";
import { shortcutLabel } from "@kushi/core/core/keyboard/index.ts";
import { platform } from "../../editor/view/index.ts";

/**
 * 搜尋 in the sidebar, under the vault menu (AppShell in
 * docs/design-system.md): opens the quick switcher, its shortcut at the end
 * of the row.
 */
export const SearchEntry = (props: { readonly onOpen: () => void }) => (
  <button type="button" className="sidebar-entry" aria-haspopup="dialog" onClick={props.onOpen}>
    <SearchIcon />
    搜尋
    <span className="sidebar-entry-shortcut">{shortcutLabel("quickSwitcher", platform())}</span>
  </button>
);

/** ＋ 新增筆記 at the bottom of the sidebar: makes a note where `newNote` in vault-shell.tsx says. */
export const NewNoteEntry = (props: { readonly onNewNote: () => void }) => (
  <button
    type="button"
    className="sidebar-entry"
    // A double click is one: its second press would take the focus from the
    // new note's name, and its second click would make another note.
    onMouseDown={(event) => {
      if (event.detail > 1) event.preventDefault();
    }}
    onClick={(event) => {
      if (event.detail <= 1) props.onNewNote();
    }}
  >
    <PlusIcon />
    新增筆記
  </button>
);

/** 瀏覽目錄… at the bottom of the sidebar: shows the file tree in place of the note list. */
export const BrowseFoldersEntry = (props: {
  readonly ref: Ref<HTMLButtonElement>;
  readonly onBrowse: () => void;
}) => (
  <button ref={props.ref} type="button" className="sidebar-entry" onClick={props.onBrowse}>
    瀏覽目錄…
  </button>
);

/** ‹ 最近修改 above the file tree: shows the note list again. */
export const RecentlyModifiedEntry = (props: {
  readonly ref: Ref<HTMLButtonElement>;
  readonly onBack: () => void;
}) => (
  <button ref={props.ref} type="button" className="sidebar-entry" onClick={props.onBack}>
    <BackIcon />
    最近修改
  </button>
);

/** A magnifying glass, 14px in the sidebar (Icons in docs/design-system.md). */
const SearchIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <circle cx="7" cy="7" r="4.25" strokeWidth="1.5" />
    <path d="m10.25 10.25 3.25 3.25" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

/** ＋, 14px in the sidebar (Icons in docs/design-system.md). */
const PlusIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path d="M8 3v10M3 8h10" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

/** ‹, 14px in the sidebar (Icons in docs/design-system.md). */
export const BackIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
    <path
      d="M10 3.5 5.5 8l4.5 4.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
