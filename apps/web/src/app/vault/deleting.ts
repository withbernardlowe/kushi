/**
 * Deleting (刪除) in the open vault: a file goes to the trash (垃圾桶) of
 * where the vault is kept, never away for good (ADR 0018), and a folder's
 * files go there one by one. No link to them is rewritten: they work again
 * once the files are put back.
 */
import { useRouter } from "@tanstack/react-router";
import {
  FileNotFound,
  filesIn,
  folderAt,
  type FolderNotEmpty,
  isWithin,
  moveToTrash,
  nameOf,
  type NotePath,
  parseNotePath,
  retryingChangedOutside,
  type TrashFileError,
  type Vault,
  type VaultAccessFailed,
  type VaultFolder,
  visibleTree,
} from "@kushi/core/core/vault/index.ts";
import {
  type AsyncResult,
  err,
  gen,
  match,
  ok,
  unreachable,
} from "@kushi/core/lib/result/index.ts";
import type { ExtendedCapabilities } from "@kushi/core/sync/capabilities.ts";
import {
  type DiagnosticId,
  failureOf,
  fileAt,
  folderAt as folderPath,
} from "@kushi/core/sync/diagnostics/index.ts";
import { adapterIn, vaultIn } from "../../adapters/remote-vault.ts";
import { type Notices, showClosableWarning, useNotices } from "../notice/notices.ts";
import { shownName } from "./moving.ts";
import type { OpenNote } from "./open-notes.ts";
import { useRecorder } from "./recording.ts";
import { useSaving } from "./saving-context.ts";
import { useCapabilities, useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** Where the open vault puts what is deleted (垃圾桶), and how the screen says it. */
export type Trash = {
  /**
   * Puts the file at `path` there, as it is now, its requests part of
   * `operation` in the Diagnostic Log (診斷紀錄). One that fails stays where it is.
   */
  readonly putFile: (path: NotePath, operation?: DiagnosticId) => AsyncResult<void, TrashFileError>;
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
  putFile: (path, operation) => {
    const asked = adapterIn({ vault, capabilities: { trashFile } }, operation);
    const put = asked.capabilities.trashFile ?? trashFile;
    return retryingChangedOutside(TRASH_TRIES, () =>
      gen(async function* () {
        const version = yield* await asked.vault.readVersion(path);
        return yield* await put(path, version);
      }),
    );
  },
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

/** The note, open or closed, has changes that could not be saved: deleting it would lose them. */
export class NotSaved {
  readonly _tag = "NotSaved";
  constructor(readonly path: NotePath) {}
}

export type DeleteFileError = NotSaved | TrashFileError;

/** What deleting works with. */
type Deleting = {
  readonly vault: Vault;
  readonly trash: Trash;
  /** The editor on the note at a path, if one is open. */
  readonly editorAt: (path: NotePath) => OpenNote | undefined;
  /** Whether the note at a path was closed with changes that could not be written. */
  readonly closedUnwritten: (path: NotePath) => boolean;
  /** Called as each file goes to the trash, no text of it left in an editor. */
  readonly onDeleted: (path: NotePath) => void;
};

/**
 * Deletes one file: puts it in `trash`, for its editor, if one is open
 * (`editorAt`), to write nothing more. Every change typed is to be written
 * before (`AutosaveGroup.flush`); a note that still has some, open or
 * closed, is not deleted. Text typed while the file moves is not in the
 * trash: the note then stays open, and writing it finds the file gone, which
 * asks whether to put it back (存回原處), as for one deleted outside Kushi.
 */
const deleteOneFile = async (
  { vault, trash, editorAt, closedUnwritten, onDeleted }: Deleting,
  path: NotePath,
): AsyncResult<void, DeleteFileError> => {
  const editor = editorAt(path);
  if (editor?.pending() === true || closedUnwritten(path)) {
    // Changes to a note gone outside cannot be saved either: say it is gone.
    const there = await vault.readVersion(path);
    const gone = there._tag === "Err" && there.error._tag === "FileNotFound";
    return err(gone ? new FileNotFound(path) : new NotSaved(path));
  }
  const resume = await editor?.hold();
  const put = await trash.putFile(path);
  const typedMeanwhile = editor?.pending() === true;
  if (put._tag === "Ok" && !typedMeanwhile) {
    editor?.deleted();
    onDeleted(path);
  }
  resume?.();
  return put;
};

/** A folder's delete stopped, or left something of it: what went before stays in the trash. */
class FolderNotDeleted {
  readonly _tag = "FolderNotDeleted";
  constructor(
    /** Whether any of it was deleted. */
    readonly partly: boolean,
    /** The file or folder in it (or itself) that is still there. */
    readonly failed: NotePath,
    readonly error: Exclude<DeleteFileError, FileNotFound> | FolderNotEmpty,
  ) {}
}

/** FileNotFound: no folder is at the path. VaultAccessFailed: what is in it cannot be listed. */
type DeleteFolderError = FileNotFound | FolderNotDeleted | VaultAccessFailed;

/** `folder` and every folder in it, each after the folders in it. */
const foldersDeepestFirst = (folder: VaultFolder): readonly NotePath[] => [
  ...folder.children.flatMap((entry) =>
    entry.kind === "folder" ? foldersDeepestFirst(entry) : [],
  ),
  folder.path,
];

/**
 * Deletes the folder at `path` as it is now, whatever the last listing
 * showed: each file in it goes to the trash, those gone outside meanwhile
 * skipped, then the folders left are removed, deepest first. Notes with
 * changes that could not be written go first, then those open in an editor,
 * right after their changes were written: one that cannot be saved stops it
 * before anything is deleted. A file that fails
 * stops it there. A folder with something in it again, or with a dot entry
 * the vault does not list (`.DS_Store`), stays, the others removed.
 */
const deleteFolder = async (
  deleting: Deleting,
  path: NotePath,
): AsyncResult<void, DeleteFolderError> => {
  const { vault, editorAt, closedUnwritten } = deleting;
  const listed = await vault.listTree();
  if (listed._tag === "Err") return listed;
  const folder = folderAt(visibleTree(listed.value), path);
  if (folder === undefined) return err(new FileNotFound(path));
  const files = filesIn(folder.children).map((file) => file.path);
  const turn = (file: NotePath) =>
    closedUnwritten(file) ? 0 : editorAt(file) !== undefined ? 1 : 2;
  let partly = false;
  for (const file of files.toSorted((a, b) => turn(a) - turn(b))) {
    const deleted = await deleteOneFile(deleting, file);
    if (deleted._tag === "Ok") partly = true;
    else if (deleted.error._tag !== "FileNotFound") {
      return err(new FolderNotDeleted(partly, file, deleted.error));
    }
  }
  let notEmpty: FolderNotEmpty | undefined;
  for (const each of foldersDeepestFirst(folder)) {
    const removed = await vault.removeEmptyFolder(each);
    if (removed._tag === "Ok") {
      partly = true;
      continue;
    }
    const stopped = match(removed.error, {
      VaultAccessFailed: (error): DeleteFolderError | undefined =>
        new FolderNotDeleted(partly, each, error),
      FolderNotEmpty: (error) => {
        notEmpty ??= error;
        return undefined;
      },
      // The folder itself: moved away whole, just after it was listed.
      FileNotFound: (error) => (each === path && !partly ? error : undefined),
    });
    if (stopped !== undefined) return err(stopped);
  }
  return notEmpty === undefined
    ? ok(undefined)
    : err(new FolderNotDeleted(partly, notEmpty.path, notEmpty));
};

/** How a deletion went, as the Diagnostic Log (診斷紀錄) tells it. */
const recordedAs = (error: DeleteFileError | DeleteFolderError) => {
  switch (error._tag) {
    case "FileNotFound":
      return { outcome: "gone", ...failureOf(error) } as const;
    case "FolderNotDeleted":
      return {
        outcome: error.partly ? "partly" : "failed",
        ...failureOf(error.error),
        // Whether it is a file or a folder follows from what failed.
        stoppedAt:
          error.error._tag === "FolderNotEmpty" ? folderPath(error.failed) : fileAt(error.failed),
      } as const;
    case "ChangedOutside":
    case "NotSaved":
    case "VaultAccessFailed":
      return { outcome: "failed", ...failureOf(error) } as const;
    default:
      return unreachable(error);
  }
};

/** What the file tree deletes: the file or the folder at `path`. */
export type DeleteTarget = { readonly kind: "file" | "folder"; readonly path: NotePath };

/** Says why `target` was not deleted, or not all of it; it stays until closed. */
const showNotDeleted = (
  notices: Notices,
  { kind, path }: DeleteTarget,
  error: DeleteFileError | DeleteFolderError,
) => {
  const name = kind === "folder" ? nameOf(path) : shownName(path);
  const text = match(error, {
    FileNotFound: (): string => `「${name}」已經不在原來的位置，沒有刪除。`,
    ChangedOutside: () => `「${name}」一直在別的地方被改，沒有刪除。`,
    NotSaved: () => `「${name}」還有沒存進去的修改，沒有刪除。`,
    VaultAccessFailed: () => `「${name}」沒有刪除。`,
    FolderNotDeleted: ({ partly, failed, error: cause }) => {
      const why = match(cause, {
        ChangedOutside: (): string => `「${shownName(failed)}」一直在別的地方被改`,
        NotSaved: () => `「${shownName(failed)}」還有沒存進去的修改`,
        VaultAccessFailed: () => `「${shownName(failed)}」刪不掉`,
        FolderNotEmpty: () => "裡面還有 Kushi 沒列出或剛放進去的檔案",
      });
      return `「${name}」${partly ? "只刪了一部分" : "沒有刪除"}：${why}。`;
    },
  });
  showClosableWarning(notices, `not-deleted:${path}`, text);
};

/**
 * Deletes a file or a folder of the open vault into `trash`, for the file
 * tree. First every change typed is written, so what goes is the latest;
 * the note open deleted, the main area goes back to 「從左邊選一篇筆記。」.
 * The vault is listed again either way, which takes what went off the tree,
 * the note list, the link suggestions and the recent notes, and a notice
 * says how it went. `onGone` is called before the listing once nothing is
 * at the target's path: deleted, or found gone outside Kushi.
 */
export const useDeleteEntry = (): ((
  trash: Trash,
  target: DeleteTarget,
  onGone?: () => void,
) => Promise<void>) => {
  const vault = useVault();
  const { autosaves, openNotes } = useSaving();
  const listing = useVaultListing();
  const notices = useNotices();
  const router = useRouter();
  const recorder = useRecorder();
  /** The path of the note open now: the person may have opened another meanwhile. */
  const current = (): NotePath | undefined => {
    const matched = router.matchRoute({ to: "/n/$" });
    if (matched === false) return undefined;
    const { _splat: raw } = matched;
    const path = parseNotePath(raw ?? "");
    return path._tag === "Ok" ? path.value : undefined;
  };
  const showNoNote = () => void router.navigate({ to: "/", replace: true });
  return async (trash, target, onGone) => {
    const { kind, path } = target;
    const operation = recorder.start("EntryDeleted");
    operation.step("save");
    await autosaves.flush();
    operation.step("delete");
    let files = 0;
    const deleting: Deleting = {
      vault: vaultIn(vault, operation.id),
      trash: {
        ...trash,
        putFile: (file) => {
          const putting = trash.putFile(file, operation.id);
          const count = (put: Awaited<typeof putting>) => {
            if (put._tag === "Ok") files += 1;
          };
          void putting.then(count, () => undefined);
          return putting;
        },
      },
      editorAt: openNotes.get,
      closedUnwritten: openNotes.hasUnwritten,
      // At once, not when a whole folder is done: nothing typed there is written any more.
      onDeleted: (file) => {
        if (current() === file) showNoNote();
      },
    };
    const deleted = await (kind === "folder" ? deleteFolder : deleteOneFile)(deleting, path);
    operation.end({
      path: kind === "folder" ? folderPath(path) : fileAt(path),
      files,
      ...(deleted._tag === "Ok" ? { outcome: "deleted" } : recordedAs(deleted.error)),
    });
    if (deleted._tag === "Ok" || deleted.error._tag === "FileNotFound") onGone?.();
    if (deleted._tag === "Ok") {
      // A note of the folder gone outside before its turn: its page closes too, unless changes are left in it.
      const open = current();
      const editor = open === undefined ? undefined : openNotes.get(open);
      if (open !== undefined && isWithin(open, path) && editor?.pending() !== true) {
        editor?.deleted();
        showNoNote();
      }
    }
    await listing.list();
    match(deleted, {
      Ok: () => {
        notices.dismiss(`not-deleted:${path}`);
        notices.show({
          key: `deleted:${path}`,
          tone: "info",
          text: `已把「${kind === "folder" ? nameOf(path) : shownName(path)}」${trash.done}。`,
        });
      },
      Err: ({ error }) => showNotDeleted(notices, target, error),
    });
  };
};
