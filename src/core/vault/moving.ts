/**
 * Moves made of the vault's own operations: one file, tried again when it
 * changes outside meanwhile, and a whole folder, which the vault does not
 * offer (see `Vault.removeEmptyFolder`), file by file.
 */
import { type AsyncResult, err, gen } from "../../lib/result/index.ts";
import { movedAlong, type NotePath } from "./note-path.ts";
import { retryingChangedOutside } from "./retrying.ts";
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
export const moveOneFile = (
  vault: Vault,
  from: NotePath,
  to: NotePath,
): AsyncResult<void, MoveError> =>
  retryingChangedOutside(MOVE_TRIES, () =>
    gen(async function* () {
      const version = yield* await vault.readVersion(from);
      return yield* await vault.moveFile(from, to, version);
    }),
  );

/** What moving a folder does, step by step. */
export type FolderMove = {
  /** The folders to create at the destination, each before the folders in it, empty ones too. */
  readonly folders: readonly NotePath[];
  /** Every file in the folder, at any depth: its path now to its path after the move. */
  readonly files: ReadonlyMap<NotePath, NotePath>;
  /** The folders left behind, to remove once empty, each after the folders in it. */
  readonly left: readonly NotePath[];
};

/** The steps that move the folder `folder`, as listed, to `to`. */
export const planFolderMove = (folder: VaultFolder, to: NotePath): FolderMove => {
  const folders: NotePath[] = [];
  const files = new Map<NotePath, NotePath>();
  const walk = (entry: VaultEntry) => {
    const moved = movedAlong(entry.path, folder.path, to);
    if (entry.kind === "file") {
      files.set(entry.path, moved);
      return;
    }
    folders.push(moved);
    entry.children.forEach(walk);
  };
  walk(folder);
  const left = folders.map((moved) => movedAlong(moved, to, folder.path)).toReversed();
  return { folders, files, left };
};

/**
 * A folder's move stopped at a file that failed to move, after others
 * did: those stay moved, the failed one and those after it where they were.
 */
export class PartlyMoved {
  readonly _tag = "PartlyMoved";
  constructor(
    /** The files that moved: path before to path after. */
    readonly moved: ReadonlyMap<NotePath, NotePath>,
    /** The file that failed to move. */
    readonly failed: NotePath,
    /** Where the failed file was to go. */
    readonly to: NotePath,
    readonly error: MoveError,
  ) {}
}

export type MoveFolderError = CreateFolderError | MoveError | PartlyMoved;

/** The move of `from`, failing as PartlyMoved once the files of `moved` have moved before it. */
const movingAfter = async (
  moving: AsyncResult<void, MoveError>,
  moved: ReadonlyMap<NotePath, NotePath>,
  from: NotePath,
  to: NotePath,
): AsyncResult<void, MoveError | PartlyMoved> => {
  const result = await moving;
  if (result._tag === "Ok" || moved.size === 0) return result;
  return err(new PartlyMoved(new Map(moved), from, to, result.error));
};

/**
 * Moves a folder (`planFolderMove`): creates the folders at the
 * destination, the first failing when anything is already there, so
 * nothing moves; moves each file; then removes the folders left behind. A
 * folder that cannot be removed (it holds a dot entry the listing leaves
 * out, `.DS_Store`) stays: everything listed has moved all the same. A
 * file that fails to move stops the move there: with files before it
 * already moved, the move fails as PartlyMoved.
 */
export const moveFolder = (vault: Vault, move: FolderMove): AsyncResult<void, MoveFolderError> =>
  gen(async function* () {
    for (const folder of move.folders) yield* await vault.createFolder(folder);
    const moved = new Map<NotePath, NotePath>();
    for (const [from, to] of move.files) {
      yield* await movingAfter(moveOneFile(vault, from, to), moved, from, to);
      moved.set(from, to);
    }
    for (const folder of move.left) await vault.removeEmptyFolder(folder);
    return undefined;
  });
