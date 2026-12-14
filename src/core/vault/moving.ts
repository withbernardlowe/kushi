/**
 * Moves made of the vault's own operations: one file, tried again when it
 * changes outside meanwhile, and a whole folder, which the vault does not
 * offer (see `Vault.removeEmptyFolder`), file by file.
 */
import { type AsyncResult, match, ok, panic } from "../../lib/result/index.ts";
import { type NotePath, parseNotePath } from "./note-path.ts";
import type {
  CreateFolderError,
  MoveFileError,
  ReadVersionError,
  Vault,
  VaultEntry,
  VaultFolder,
} from "./vault.ts";

/** How many times a move is tried when the file keeps changing outside in between. */
const MOVE_TRIES = 3;

export type MoveError = MoveFileError | ReadVersionError;

/**
 * Moves the file at `from` to `to`. A move does not touch the content, so a
 * file changed outside between reading its version and moving it is moved
 * at its new version, up to `MOVE_TRIES` times.
 */
export const moveOneFile = async (
  vault: Vault,
  from: NotePath,
  to: NotePath,
  tries = MOVE_TRIES,
): AsyncResult<void, MoveError> => {
  const version = await vault.readVersion(from);
  if (version._tag === "Err") return version;
  const moved = await vault.moveFile(from, to, version.value);
  if (moved._tag === "Err" && moved.error._tag === "ChangedOutside" && tries > 1) {
    return moveOneFile(vault, from, to, tries - 1);
  }
  return moved;
};

/** What moving a folder does, step by step. */
export type FolderMove = {
  /** The folders to create at the destination, each before the folders in it, empty ones too. */
  readonly folders: readonly NotePath[];
  /** Every file in the folder, at any depth: its path now to its path after the move. */
  readonly files: ReadonlyMap<NotePath, NotePath>;
  /** The folders left behind, to remove once empty, each after the folders in it. */
  readonly left: readonly NotePath[];
};

/** `path`, inside the folder `from`, as it is once `from` is at `to`. */
const movedPath = (path: NotePath, from: NotePath, to: NotePath): NotePath =>
  match(parseNotePath(`${to}${path.slice(from.length)}`), {
    Ok: ({ value }) => value,
    Err: () => panic(`"${path}" is not inside "${from}"`),
  });

/** The steps that move the folder `folder`, as listed, to `to`. */
export const planFolderMove = (folder: VaultFolder, to: NotePath): FolderMove => {
  const folders: NotePath[] = [];
  const files = new Map<NotePath, NotePath>();
  const walk = (entry: VaultEntry) => {
    const moved = movedPath(entry.path, folder.path, to);
    if (entry.kind === "file") {
      files.set(entry.path, moved);
      return;
    }
    folders.push(moved);
    entry.children.forEach(walk);
  };
  walk(folder);
  const left = folders.map((moved) => movedPath(moved, to, folder.path)).toReversed();
  return { folders, files, left };
};

export type MoveFolderError = CreateFolderError | MoveError;

/**
 * Moves a folder (`planFolderMove`): creates the folders at the
 * destination, the first failing when anything is already there, so
 * nothing moves; moves each file; then removes the folders left behind. A
 * folder that cannot be removed (it holds a dot entry the listing leaves
 * out, `.DS_Store`) stays: everything listed has moved all the same. A
 * file that fails to move stops the move there, the files before it
 * already moved.
 */
export const moveFolder = async (
  vault: Vault,
  move: FolderMove,
): AsyncResult<void, MoveFolderError> => {
  for (const folder of move.folders) {
    const created = await vault.createFolder(folder);
    if (created._tag === "Err") return created;
  }
  for (const [from, to] of move.files) {
    const moved = await moveOneFile(vault, from, to);
    if (moved._tag === "Err") return moved;
  }
  for (const folder of move.left) await vault.removeEmptyFolder(folder);
  return ok(undefined);
};
