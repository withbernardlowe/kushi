import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import type { RefObject } from "react";
import { nameOf, type NotePath } from "@kushi/core/core/vault/index.ts";
import { BackIcon, FolderIcon, SearchIcon, TasksIcon } from "../icons.tsx";
import { type FolderPageHandle, FolderPageMenu, FolderPageTitle } from "../vault/folder-page.tsx";
import { useVault } from "../vault/vault-context.ts";
import { NotePlace } from "./breadcrumb.tsx";
import type { CommandActions } from "./commands.ts";
import { VaultMenu } from "./vault-menu.tsx";

/** The page the phone layout shows (MobileShell in docs/design-system.md), as `data-page` says it. */
export type PhonePage =
  | { readonly kind: "list" }
  | {
      readonly kind: "folder";
      /** Undefined for the root. */
      readonly folder: NotePath | undefined;
      /** Whether there is no such folder. */
      readonly gone: boolean;
      /** Up one folder; undefined where only the list is above. */
      readonly goUp: (() => void) | undefined;
    }
  /** A note's, or any other laid out as one. */
  | { readonly kind: "note" };

/**
 * The start of the phone layout's top bar, up to the sync status: the vault
 * menu on the list page; elsewhere ‹ and, in the middle, where the page is.
 */
export const PhoneTopBarStart = (props: {
  readonly page: PhonePage;
  readonly actions: CommandActions;
}) => {
  const { page } = props;
  const vault = useVault();
  const navigate = useNavigate();
  const { listEntry } = useRouteContext({ from: "__root__" });
  if (page.kind === "list") return <VaultMenu vaultName={vault.name} actions={props.actions} />;
  const goUp = page.kind === "folder" ? page.goUp : undefined;
  return (
    <>
      <button
        // Made again for each folder, so that the focus goes to the new page.
        key={page.kind === "folder" ? `folder:${page.folder ?? ""}` : "note"}
        type="button"
        className="top-bar-button"
        aria-label={goUp === undefined ? "回到清單" : "回到上一層"}
        onClick={goUp ?? listEntry.goToList}
      >
        <BackIcon />
      </button>
      {page.kind === "note" && (
        <NotePlace onBrowse={(to) => void navigate({ to: "/f/$", params: { _splat: to } })} />
      )}
      {page.kind === "folder" && !page.gone && (
        <FolderPageTitle
          key={page.folder ?? ""}
          name={page.folder === undefined ? vault.name : nameOf(page.folder)}
        />
      )}
    </>
  );
};

/** The end of the phone layout's top bar, after the sync status; a note's ⋯ is the shell's, as on a computer. */
export const PhoneTopBarEnd = (props: {
  readonly page: PhonePage;
  readonly filterFolder: NotePath | undefined;
  readonly onSearch: () => void;
  readonly onNewNote: () => void;
  readonly folderPage: RefObject<FolderPageHandle | null>;
  readonly folderMenu: RefObject<HTMLButtonElement | null>;
}) => {
  const { page } = props;
  if (page.kind === "list") {
    return (
      <>
        <Link to="/tasks" className="top-bar-button" aria-label="任務">
          <TasksIcon />
        </Link>
        <Link
          to="/f/$"
          params={{ _splat: props.filterFolder ?? "" }}
          className="top-bar-button"
          aria-label="瀏覽目錄"
        >
          <FolderIcon />
        </Link>
        <button
          type="button"
          className="top-bar-button"
          aria-label="搜尋"
          aria-haspopup="dialog"
          onClick={props.onSearch}
        >
          <SearchIcon />
        </button>
      </>
    );
  }
  if (page.kind === "note" || page.gone) return null;
  return (
    <FolderPageMenu
      folder={page.folder}
      page={props.folderPage}
      buttonRef={props.folderMenu}
      onNewNote={props.onNewNote}
    />
  );
};
