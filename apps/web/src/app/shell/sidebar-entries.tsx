import { Link } from "@tanstack/react-router";
import type { MouseEvent, Ref } from "react";
import { shortcutLabel } from "@kushi/core/core/keyboard/index.ts";
import { platform } from "../../editor/view/index.ts";
import { BackIcon, PlusIcon, SearchIcon, TasksIcon } from "../icons.tsx";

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

/** 任務 in the sidebar, under 搜尋: opens the task page (任務頁), and is the current item there. */
export const TasksEntry = () => (
  <Link to="/tasks" className="sidebar-entry">
    <TasksIcon />
    任務
  </Link>
);

/**
 * Has a button do `run` once for a double click: its second press would
 * take the focus from the new note's name, and its second click would make
 * another note.
 */
const onceEvenDoubleClicked = (run: () => void) => ({
  onMouseDown: (event: MouseEvent) => {
    if (event.detail > 1) event.preventDefault();
  },
  onClick: (event: MouseEvent) => {
    if (event.detail <= 1) run();
  },
});

/** ＋ 新增筆記 at the bottom of the sidebar: makes a note where `newNote` in vault-shell.tsx says. */
export const NewNoteEntry = (props: { readonly onNewNote: () => void }) => (
  <button type="button" className="sidebar-entry" {...onceEvenDoubleClicked(props.onNewNote)}>
    <PlusIcon />
    新增筆記
  </button>
);

/** ＋ at the bottom right of a page of notes in the phone layout (MobileShell in docs/design-system.md). */
export const NewNoteButton = (props: { readonly onNewNote: () => void }) => (
  <button
    type="button"
    className="add-button new-note-button"
    aria-label="新增筆記"
    {...onceEvenDoubleClicked(props.onNewNote)}
  >
    <PlusIcon />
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
