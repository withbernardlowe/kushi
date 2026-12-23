/**
 * The trash (垃圾桶, ADR 0018) of a vault in a folder on this computer: its
 * `.trash/` folder, where Obsidian puts deleted files too. The vault does
 * not list it, as it does not list any dot entry.
 */
import { type AsyncResult, err, ok } from "../../lib/result/index.ts";
import { moveOneFile } from "./moving.ts";
import {
  childPath,
  folderOf,
  isWithin,
  nameOf,
  type NotePath,
  splitExtension,
} from "./note-path.ts";
import { type AlreadyExists, type MoveFileError, type Vault, VaultAccessFailed } from "./vault.ts";

const TRASH_FOLDER = childPath(undefined, ".trash");

/** Whether `path` is `.trash/` itself or anything in it. */
export const isInTrash = (path: string): boolean => isWithin(path, TRASH_FOLDER);

/** Why a file did not go to the trash; it is where it was. FileNotFound: nothing is at its path. */
export type TrashFileError = Exclude<MoveFileError, AlreadyExists>;

/** Where the file at `path` goes in `.trash/`: at its own path there, the `number`th to go from it. */
const pathInTrash = (path: NotePath, number: number): NotePath => {
  const [base, extension] = splitExtension(nameOf(path));
  const name = number === 1 ? nameOf(path) : `${base} ${number}${extension}`;
  const above = [TRASH_FOLDER, folderOf(path), name].filter((part) => part !== undefined);
  return childPath(undefined, above.join("/"));
};

/**
 * Moves the file at `path` into `.trash/`, keeping its path from the root.
 * Where something is there already, the name gets the first free number
 * before its extension: 想法 2.md, 想法 3.md…
 */
export const moveToTrash = async (
  vault: Vault,
  path: NotePath,
): AsyncResult<void, TrashFileError> => {
  for (let number = 1; ; number += 1) {
    const moved = await moveOneFile(vault, path, pathInTrash(path, number));
    if (moved._tag === "Ok") return ok(undefined);
    const { error } = moved;
    if (error._tag === "AlreadyExists") continue;
    // Not the file gone: a file in .trash/ stands where one of its folders has to be.
    if (error._tag === "FileNotFound" && error.path !== path) {
      return err(new VaultAccessFailed(error));
    }
    return err(error);
  }
};
