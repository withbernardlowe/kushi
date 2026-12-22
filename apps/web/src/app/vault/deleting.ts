/**
 * Deleting (刪除) in the open vault: a file goes to the trash (垃圾桶) of
 * where the vault is kept, never away for good (ADR 0018). No link to it is
 * rewritten: they work again once it is put back.
 */
import { useRouter } from "@tanstack/react-router";
import {
  FileNotFound,
  moveToTrash,
  type NotePath,
  retryingChangedOutside,
  type TrashFileError,
  type Vault,
} from "@kushi/core/core/vault/index.ts";
import { type AsyncResult, err, gen, match } from "@kushi/core/lib/result/index.ts";
import type { ExtendedCapabilities } from "@kushi/core/sync/capabilities.ts";
import { type Notices, showClosableWarning, useNotices } from "../notice/notices.ts";
import { shownName } from "./moving.ts";
import type { OpenNote } from "./open-notes.ts";
import { useSaving } from "./saving-context.ts";
import { useCapabilities, useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** Where the open vault puts what is deleted (垃圾桶), and how the screen says it. */
export type Trash = {
  /** Puts the file at `path` there, as it is now. One that fails stays where it is. */
  readonly putFile: (path: NotePath) => AsyncResult<void, TrashFileError>;
  /** What the dialog says will happen. */
  readonly explanation: string;
  /** What the notice says was done, after 已把「〈名稱〉」. */
  readonly done: string;
};

/** The trash of a vault in a folder on this computer: its `.trash/`, as Obsidian has it. */
const folderTrash = (vault: Vault): Trash => ({
  putFile: (path) => moveToTrash(vault, path),
  explanation: "會移到筆記庫的 .trash 目錄。",
  done: "移到 .trash",
});

/** How many times a file is put in the server's trash when it keeps changing elsewhere in between. */
const TRASH_TRIES = 3;

/**
 * The trash of a vault read and written on a server that has one
 * (`trashFile`), its files kept for 30 days: offline too, the file going
 * there once the server is reached.
 */
const serverTrash = (vault: Vault, trashFile: ExtendedCapabilities["trashFile"]): Trash => ({
  // Deleted as it is now: one changed elsewhere since its version was read goes at its new one.
  putFile: (path) =>
    retryingChangedOutside(TRASH_TRIES, () =>
      gen(async function* () {
        const version = yield* await vault.readVersion(path);
        return yield* await trashFile(path, version);
      }),
    ),
  explanation: "會移到垃圾桶，30 天內可以還原。",
  done: "移到垃圾桶",
});

/**
 * The open vault's trash: the server's when the vault offers it
 * (`trashFile`), else the vault's own `.trash/`. A Local Copy has its
 * folder's; while that folder waits for the browser's permission, the vault
 * is read and written on the server and offers the server's.
 */
export const useTrash = (): Trash => {
  const vault = useVault();
  const { trashFile } = useCapabilities();
  return trashFile === undefined ? folderTrash(vault) : serverTrash(vault, trashFile);
};

/** The note is open with changes that could not be saved: deleting it would lose them. */
export class NotSaved {
  readonly _tag = "NotSaved";
  constructor(readonly path: NotePath) {}
}

export type DeleteFileError = NotSaved | TrashFileError;

/**
 * Deletes one file: puts it in `trash`, for its editor, if one is open
 * (`editorAt`), to write nothing more. Every change typed is to be written
 * before (`AutosaveGroup.flush`); a note that still has some is not deleted.
 */
export const deleteOneFile = async (
  {
    vault,
    trash,
    editorAt,
  }: {
    readonly vault: Vault;
    readonly trash: Trash;
    readonly editorAt: (path: NotePath) => OpenNote | undefined;
  },
  path: NotePath,
): AsyncResult<void, DeleteFileError> => {
  const editor = editorAt(path);
  if (editor?.pending() === true) {
    // Changes to a note gone outside cannot be saved either: say it is gone.
    const there = await vault.readVersion(path);
    const gone = there._tag === "Err" && there.error._tag === "FileNotFound";
    return err(gone ? new FileNotFound(path) : new NotSaved(path));
  }
  const resume = await editor?.hold();
  const put = await trash.putFile(path);
  if (put._tag === "Ok") editor?.deleted();
  resume?.();
  return put;
};

/** Says why the file at `path` was not deleted; it stays until closed. */
const showNotDeleted = (notices: Notices, path: NotePath, error: DeleteFileError) => {
  const name = shownName(path);
  const text = match(error, {
    FileNotFound: (): string => `「${name}」已經不在原來的位置，沒有刪除。`,
    ChangedOutside: () => `「${name}」一直在別的地方被改，沒有刪除。`,
    NotSaved: () => `「${name}」還有沒存進去的修改，沒有刪除。`,
    VaultAccessFailed: () => `「${name}」沒有刪除。`,
  });
  showClosableWarning(notices, `not-deleted:${path}`, text);
};

/**
 * Deletes a file of the open vault into `trash`, for the file tree. First
 * every change typed is written, so what goes is the latest; the note open
 * deleted, the main area goes back to 「從左邊選一篇筆記。」. The vault is
 * listed again either way, which takes the file off the tree, the note
 * list, the link suggestions and the recent notes, and a notice says how it
 * went. `onGone` is called before the listing once nothing is at `path`:
 * deleted, or found gone outside Kushi.
 */
export const useDeleteFile = (): ((
  trash: Trash,
  path: NotePath,
  onGone?: () => void,
) => Promise<void>) => {
  const vault = useVault();
  const { autosaves, openNotes } = useSaving();
  const listing = useVaultListing();
  const notices = useNotices();
  const router = useRouter();
  return async (trash, path, onGone) => {
    await autosaves.flush();
    const deleted = await deleteOneFile({ vault, trash, editorAt: openNotes.get }, path);
    if (deleted._tag === "Ok" || deleted.error._tag === "FileNotFound") onGone?.();
    // Whether it is open is asked now: the person may have opened another note meanwhile.
    if (
      deleted._tag === "Ok" &&
      router.matchRoute({ to: "/n/$", params: { _splat: path } }) !== false
    ) {
      void router.navigate({ to: "/", replace: true });
    }
    await listing.list();
    match(deleted, {
      Ok: () => {
        notices.dismiss(`not-deleted:${path}`);
        notices.show({
          key: `deleted:${path}`,
          tone: "info",
          text: `已把「${shownName(path)}」${trash.done}。`,
        });
      },
      Err: ({ error }) => showNotDeleted(notices, path, error),
    });
  };
};
