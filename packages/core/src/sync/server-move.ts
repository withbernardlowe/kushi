// What a move on a Kushi server does to links (ADR 0009, ADR 0011): the plan
// the server rewrites links with, and which notes it needs to look at. The
// in-memory server and the Worker both plan with these, and a client that
// redoes a rewrite on a note it has not sent yet plans the same way from the
// change log, so all three rewrite alike.
import { filesAfterMoves, vaultFilesOfPaths } from "../core/links/index.ts";
import { isNote, isWithin, movedAlong, type NotePath } from "../core/vault/index.ts";
import { linkNameOf, type MovePlan } from "../editor/core/index.ts";

/**
 * The plan for moving the file or folder at `from` to `to` in a vault
 * whose files are `files` (every file's path, before the move): every file
 * at or inside `from`, old path to new, and the files before and after.
 */
export const planServerMove = (
  files: readonly NotePath[],
  from: NotePath,
  to: NotePath,
): MovePlan => {
  const moves = new Map(
    files.filter((path) => isWithin(path, from)).map((path) => [path, movedAlong(path, from, to)]),
  );
  const before = vaultFilesOfPaths(files);
  return { before, after: filesAfterMoves(before, moves), moves };
};

/**
 * The names (`linkNameOf`) a note's links must have one of for `plan` to
 * change them, unless the note itself moves: the names of the files that
 * move, before and after.
 */
export const namesAMoveChanges = (plan: MovePlan): Set<string> =>
  new Set([...plan.moves].flatMap(([from, to]) => [linkNameOf(from), linkNameOf(to)]));

/** The notes that move in `plan`, by their path before the move. */
export const notesMovedBy = (plan: MovePlan): NotePath[] => [...plan.moves.keys()].filter(isNote);
