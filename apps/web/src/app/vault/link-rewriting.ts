/**
 * Moving files with the links to them rewritten (ADR 0009): every note is
 * read, the files move, and each note whose links the move changes is
 * written back with them pointing where they pointed before. Only
 * `readNote`, the move and `writeNote` are used, no transaction across
 * files, so the same steps work against a remote vault.
 */
import { filesAfterMoves, type VaultFiles } from "@kushi/core/core/links/index.ts";
import {
  type CreateFolderError,
  type FileVersion,
  isNote,
  type MoveError,
  type MoveFolderError,
  type NotePath,
  type PartlyMoved,
  type ReadNoteError,
  retryingChangedOutside,
  type Vault,
  type WriteNoteError,
} from "@kushi/core/core/vault/index.ts";
import {
  linkReplacements,
  type MovePlan,
  type Moves,
  rewriteLinks,
} from "@kushi/core/editor/core/index.ts";
import { type AsyncResult, err, gen, ok, type Result } from "@kushi/core/lib/result/index.ts";
import type { ExtendedCapabilities, ServerMoveError } from "@kushi/core/sync/index.ts";
import type { OpenNote } from "./open-notes.ts";

/** How many notes are read at once: about 1.4 s for a vault of 4,000 notes (docs/research/2026-12-vault-file-discovery.md). */
const READS_AT_ONCE = 16;

/** A note as read before the move: at its path before the move. */
type ReadNote = { readonly path: NotePath; readonly text: string; readonly version: FileVersion };

/** The notes of a vault as read before a move. */
type ReadNotes = {
  readonly notes: readonly ReadNote[];
  /** The notes that could not be read for a reason that may hold links (access lost), by path before the move. */
  readonly unread: readonly NotePath[];
};

/**
 * Reads every note of `paths`, `READS_AT_ONCE` at a time, calling
 * `onRead` with how many are read so far. A note gone meanwhile has no
 * links left to rewrite, and one that is not UTF-8 is not a note Kushi can
 * open or write: both are left out. One the vault could not read (access
 * lost) is listed as unread, so the person learns its links were not
 * rewritten.
 */
const readNotes = async (
  vault: Vault,
  paths: readonly NotePath[],
  onRead: (read: number) => void,
): Promise<ReadNotes> => {
  const notes: ReadNote[] = [];
  const unread: NotePath[] = [];
  let next = 0;
  let read = 0;
  const reader = async () => {
    while (next < paths.length) {
      const path = paths[next];
      next += 1;
      if (path === undefined) continue;
      const file = await vault.readNote(path);
      if (file._tag === "Ok") notes.push({ path, ...file.value });
      else if (file.error._tag === "VaultAccessFailed") unread.push(path);
      read += 1;
      onRead(read);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, paths.length) }, reader));
  return { notes, unread };
};

/** How far a move with its links rewritten is: reading the notes, then writing the rewrites. */
export type LinkProgress = {
  readonly stage: "reading" | "writing";
  readonly done: number;
  readonly total: number;
};

/** What moving files with their links rewritten needs. */
export type LinkedMove = {
  readonly vault: Vault;
  /** The vault's files before the move: the listing (ADR 0006). */
  readonly files: VaultFiles;
  /** Every file that moves, old path to new: one file, or all of a folder's. */
  readonly moves: Moves;
  /** Makes the move itself; a folder's may stop partway (PartlyMoved). */
  readonly move: () => AsyncResult<void, MoveFolderError>;
  /** Called as notes are read, then as their rewrites are written. */
  readonly onProgress: (progress: LinkProgress) => void;
  /** The editor on the note at a path, if one is open. */
  readonly editorAt: (path: NotePath) => OpenNote | undefined;
};

/** How many times a rewrite is written when the note keeps changing outside in between. */
const WRITE_TRIES = 3;

/** What writing a note's rewrite came to: written, or the move changed none of its links. */
type RewriteWritten = "Written" | "Unchanged";

/**
 * Writes the rewrite of `note` (read at its path before the move) to its
 * path after the move, only if it is still the version read. A note changed
 * outside meanwhile is read again and its links rewritten on what it holds
 * now, no conflict copy: the rewrite is mechanical and can be made again.
 */
const writeRewrite = (
  vault: Vault,
  plan: MovePlan,
  note: ReadNote,
): AsyncResult<RewriteWritten, ReadNoteError | WriteNoteError> => {
  const path = plan.moves.get(note.path) ?? note.path;
  return retryingChangedOutside(WRITE_TRIES, (again) =>
    gen(async function* () {
      const now = again ? { path: note.path, ...(yield* await vault.readNote(path)) } : note;
      const [rewrite] = rewriteLinks(plan, [now]);
      if (rewrite === undefined) return "Unchanged" as const;
      yield* await vault.writeNote(path, rewrite.text, now.version);
      return "Written" as const;
    }),
  );
};

/** How a move with its links rewritten went, once files moved. */
export type Rewritten = {
  /** The files that moved, old path to new: all of the move's, or those before it stopped. */
  readonly moved: Moves;
  /** Why the move stopped partway; undefined when every file moved. */
  readonly stopped: PartlyMoved | undefined;
  /** How many notes had their links rewritten. */
  readonly rewritten: number;
  /** The notes, at their paths after the move, whose links could not be read or written. */
  readonly notRewritten: readonly NotePath[];
};

/** The files a move moved: all of `moves`, or the ones before a folder's move stopped. */
const movedBy = (
  moves: Moves,
  move: Result<void, MoveFolderError>,
): Result<{ moved: Moves; stopped: PartlyMoved | undefined }, CreateFolderError | MoveError> => {
  if (move._tag === "Ok") return ok({ moved: moves, stopped: undefined });
  const { error } = move;
  return error._tag === "PartlyMoved" ? ok({ moved: error.moved, stopped: error }) : err(error);
};

/**
 * Rewrites the links of the notes of `notes` open in an editor there, in
 * the editor's text. Resolves to how many it rewrote and the notes left to
 * write to their files.
 */
const rewriteInEditors = (
  plan: MovePlan,
  notes: readonly ReadNote[],
  editorAt: (path: NotePath) => OpenNote | undefined,
): { readonly rewritten: number; readonly toWrite: readonly ReadNote[] } => {
  let rewritten = 0;
  // Written under its editor, the next save would find the file changed and keep both.
  const toWrite = notes.filter(({ path }) => {
    const editor = editorAt(path);
    if (editor === undefined) return true;
    const replacementsFor = (text: string) => linkReplacements(plan, path, text);
    if (replacementsFor(editor.text()).length > 0) {
      editor.rewriteLinks(replacementsFor);
      rewritten += 1;
    }
    return false;
  });
  return { rewritten, toWrite };
};

/**
 * Moves files (`move`) and rewrites the links a move changes in every
 * note. The notes are read before the move; a move that fails rewrites
 * nothing, and one that stops partway rewrites the links the files that
 * moved change. Each rewrite is written to the note's path after the move,
 * only if it is still the version read, else on the note read again.
 *
 * A note open in an editor is rewritten there instead, in its text with
 * what is not yet written, and saved as typing is. One that moves stops
 * writing just before the move (`OpenNote.hold`), so nothing typed is
 * written to the path it leaves, and goes on at its new path.
 *
 * Resolves to how the rewriting went, or the move's error; a note that
 * cannot be written does not undo the move.
 */
export const moveRewritingLinks = async (
  linked: LinkedMove,
): AsyncResult<Rewritten, CreateFolderError | MoveError> => {
  const { vault, files, moves, editorAt } = linked;
  const paths = files.targets.map((target) => target.path).filter(isNote);
  const reading = (done: number) =>
    linked.onProgress({ stage: "reading", done, total: paths.length });
  reading(0);
  const { notes, unread } = await readNotes(vault, paths, reading);
  const movingEditors = [...moves.keys()].flatMap((from) => {
    const editor = editorAt(from);
    return editor === undefined ? [] : [{ from, editor }];
  });
  const resumes = await Promise.all(movingEditors.map(({ editor }) => editor.hold()));
  const done = movedBy(moves, await linked.move());
  if (done._tag === "Err") {
    resumes.forEach((resume) => resume());
    return done;
  }
  const { moved, stopped } = done.value;
  const plan = { before: files, after: filesAfterMoves(files, moved), moves: moved };
  const inEditors = rewriteInEditors(plan, notes, editorAt);
  for (const { from, editor } of movingEditors) {
    const to = moved.get(from);
    if (to !== undefined) editor.movedTo(to);
  }
  resumes.forEach((resume) => resume());
  const withRewrites = inEditors.toWrite.filter((note) => rewriteLinks(plan, [note]).length > 0);
  const writing = (count: number) =>
    linked.onProgress({ stage: "writing", done: count, total: withRewrites.length });
  let { rewritten } = inEditors;
  const notRewritten = unread.map((path) => moved.get(path) ?? path);
  for (const [index, note] of withRewrites.entries()) {
    writing(index);
    const written = await writeRewrite(vault, plan, note);
    if (written._tag === "Err") notRewritten.push(moved.get(note.path) ?? note.path);
    else if (written.value === "Written") rewritten += 1;
  }
  writing(withRewrites.length);
  return ok({ moved, stopped, rewritten, notRewritten });
};

/** What moving files with the server rewriting their links needs. */
export type ServerLinkedMove = {
  /** The vault's files before the move: the listing (ADR 0006). */
  readonly files: VaultFiles;
  /** Every file that moves, old path to new: one file, or all of a folder's. */
  readonly moves: Moves;
  /** Renames on the server, rewriting the links there (the adapter's capability). */
  readonly renameWithLinks: () => ReturnType<ExtendedCapabilities["renameWithLinks"]>;
  /** The editor on the note at a path, if one is open. */
  readonly editorAt: (path: NotePath) => OpenNote | undefined;
};

/**
 * Moves files with the server rewriting the links in every note, in one
 * step (ADR 0011): nothing is read here. A note open in an editor gets the
 * same rewrites in its text, with what is not yet written, so its next
 * save carries them; the server's copy has them already, and the save that
 * meets it is sent again on it (`writeRedoingRelinks`), not kept twice, or
 * not at all when the rewrites are all it has: a rename is no modification.
 * One that moves stops writing during the move and goes on at its new path.
 */
export const moveOnServerRewritingLinks = async (
  linked: ServerLinkedMove,
): AsyncResult<Rewritten, ServerMoveError> => {
  const { files, moves, editorAt } = linked;
  const movingEditors = [...moves.keys()].flatMap((from) => {
    const editor = editorAt(from);
    return editor === undefined ? [] : [{ from, to: moves.get(from) ?? from, editor }];
  });
  const resumes = await Promise.all(movingEditors.map(({ editor }) => editor.hold()));
  const renamed = await linked.renameWithLinks();
  if (renamed._tag === "Ok") {
    const plan = { before: files, after: filesAfterMoves(files, moves), moves };
    const notes = files.targets.map((target) => target.path).filter(isNote);
    for (const path of notes) {
      const editor = editorAt(path);
      if (editor === undefined) continue;
      const replacementsFor = (text: string) => linkReplacements(plan, path, text);
      if (replacementsFor(editor.text()).length > 0) editor.rewriteLinks(replacementsFor);
    }
    for (const { to, editor } of movingEditors) editor.movedTo(to);
  }
  resumes.forEach((resume) => resume());
  if (renamed._tag === "Err") return renamed;
  return ok({
    moved: moves,
    stopped: undefined,
    rewritten: renamed.value.rewritten.length,
    notRewritten: [],
  });
};
