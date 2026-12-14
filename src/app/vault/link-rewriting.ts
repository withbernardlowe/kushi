/**
 * Moving files with the links to them rewritten (ADR 0009): every note is
 * read, the files move, and each note whose links the move changes is
 * written back with them pointing where they pointed before. Only
 * `readNote`, the move and `writeNote` are used, no transaction across
 * files, so the same steps work against a remote vault.
 */
import { filesAfterMoves, type VaultFiles } from "../../core/links/index.ts";
import { type FileVersion, isNote, type NotePath, type Vault } from "../../core/vault/index.ts";
import {
  linkReplacements,
  type MovePlan,
  type Moves,
  rewriteLinks,
} from "../../editor/core/index.ts";
import { type AsyncResult, ok } from "../../lib/result/index.ts";
import type { OpenNote } from "./open-notes.ts";

/** How many notes are read at once: about 1.4 s for a vault of 4,000 notes (docs/research/2026-12-vault-file-discovery.md). */
const READS_AT_ONCE = 16;

/** A note as read before the move: at its path before the move. */
type ReadNote = { readonly path: NotePath; readonly text: string; readonly version: FileVersion };

/**
 * Reads every note of `paths`, `READS_AT_ONCE` at a time, calling
 * `onRead` with how many are read so far. A note that cannot be read
 * (gone meanwhile, not UTF-8) is left out: its links cannot be rewritten.
 */
const readNotes = async (
  vault: Vault,
  paths: readonly NotePath[],
  onRead: (read: number) => void,
): Promise<ReadNote[]> => {
  const notes: ReadNote[] = [];
  let next = 0;
  let read = 0;
  const reader = async () => {
    while (next < paths.length) {
      const path = paths[next];
      next += 1;
      if (path === undefined) continue;
      const file = await vault.readNote(path);
      if (file._tag === "Ok") notes.push({ path, ...file.value });
      read += 1;
      onRead(read);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, paths.length) }, reader));
  return notes;
};

/** What moving files with their links rewritten needs. */
export type LinkedMove<E> = {
  readonly vault: Vault;
  /** The vault's files before the move: the listing (ADR 0006). */
  readonly files: VaultFiles;
  /** Every file that moves, old path to new: one file, or all of a folder's. */
  readonly moves: Moves;
  /** Makes the move itself. */
  readonly move: () => AsyncResult<void, E>;
  /** Called as notes are read: how many are, of how many. */
  readonly onProgress: (read: number, total: number) => void;
  /** The editor on the note at a path, if one is open. */
  readonly openNote: (path: NotePath) => OpenNote | undefined;
};

/** How many times a rewrite is written when the note keeps changing outside in between. */
const WRITE_TRIES = 3;

/**
 * Writes the rewrite of `note` (read at its path before the move) to its
 * path after the move, only if it is still the version read. A note changed
 * outside meanwhile is read again and its links rewritten on what it holds
 * now, no conflict copy: the rewrite is mechanical and can be made again.
 * Resolves to whether a rewrite was written, there was none to write, or
 * it could not be written.
 */
const writeRewrite = async (
  vault: Vault,
  plan: MovePlan,
  note: ReadNote,
  tries = WRITE_TRIES,
): Promise<"Written" | "Unchanged" | "Failed"> => {
  const [rewrite] = rewriteLinks(plan, [note]);
  if (rewrite === undefined) return "Unchanged";
  const path = plan.moves.get(note.path) ?? note.path;
  const written = await vault.writeNote(path, rewrite.text, note.version);
  if (written._tag === "Ok") return "Written";
  if (written.error._tag !== "ChangedOutside" || tries <= 1) return "Failed";
  const again = await vault.readNote(path);
  if (again._tag === "Err") return "Failed";
  return writeRewrite(vault, plan, { path: note.path, ...again.value }, tries - 1);
};

/** How rewriting the links went, once the files moved. */
export type Rewritten = {
  /** How many notes had their links rewritten. */
  readonly rewritten: number;
  /** The notes, at their paths after the move, whose links could not be written. */
  readonly notRewritten: readonly NotePath[];
};

/**
 * Moves files (`move`) and rewrites the links a move changes in every
 * note. The notes are read before the move; a move that fails rewrites
 * nothing. Each rewrite is written to the note's path after the move,
 * only if it is still the version read, else on the note read again; a
 * note open in an editor, and not moved, is rewritten there instead, in
 * its text with what is not yet written, and saved as typing is. Resolves
 * to how the rewriting went, or the move's error; a note that cannot be
 * written does not undo the move.
 */
export const moveRewritingLinks = async <E>(linked: LinkedMove<E>): AsyncResult<Rewritten, E> => {
  const { vault, files, moves } = linked;
  const paths = files.targets.map((target) => target.path).filter(isNote);
  linked.onProgress(0, paths.length);
  const notes = await readNotes(vault, paths, (read) => linked.onProgress(read, paths.length));
  const moved = await linked.move();
  if (moved._tag === "Err") return moved;
  const plan = { before: files, after: filesAfterMoves(files, moves), moves };
  let rewritten = 0;
  // Written under its editor, the next save would find the file changed and keep both.
  const toWrite = notes.filter(({ path }) => {
    const open = moves.has(path) ? undefined : linked.openNote(path);
    if (open === undefined) return true;
    const replacementsFor = (text: string) => linkReplacements(plan, path, text);
    if (replacementsFor(open.text()).length > 0) {
      open.replace(replacementsFor);
      rewritten += 1;
    }
    return false;
  });
  const notRewritten: NotePath[] = [];
  for (const note of toWrite) {
    const written = await writeRewrite(vault, plan, note);
    if (written === "Written") rewritten += 1;
    if (written === "Failed") notRewritten.push(moves.get(note.path) ?? note.path);
  }
  return ok({ rewritten, notRewritten });
};
