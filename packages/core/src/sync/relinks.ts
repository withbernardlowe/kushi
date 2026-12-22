// Redoing a rename's link rewrites on a note not yet sent (衝突時重做改寫連結).
// When a write finds the note at a version it was not based on, and all
// that came between were the server rewriting its links for moves, the same
// rewrites are made on the text being sent, which is then sent again: no
// conflict copy for a change nobody typed. The client knows each rewrite
// from the change log it follows: a move, then the notes written for
// `renameLinks`, planned as the server planned them (`planServerMove`). A
// text with nothing but the rewrites is what the server holds already: it is
// not sent, so a rename is no modification (修改) of the notes it rewrites.
import type { AsyncResult } from "../lib/result/index.ts";
import { err, ok } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { encodeUtf8 } from "../lib/utf8/index.ts";
import type { FileNotFound, NotePath } from "../core/vault/index.ts";
import { isWithin, movedAlong } from "../core/vault/index.ts";
import { type MovePlan, rewriteLinks } from "../editor/core/index.ts";
import { applyChange } from "./file-list.ts";
import type {
  ChangeEvent,
  ListEntry,
  RequestError,
  ServerVault,
  ServerVersion,
  TooLarge,
  VersionConflict,
  Written,
} from "./protocol.ts";
import { planServerMove } from "./server-move.ts";

/** A rewrite of one note's links the server made for a move: the move's plan, and where the note was before it. */
export type Relink = { readonly plan: MovePlan; readonly path: NotePath };

/** `text` with the rewrites of `relinks` made, oldest first, as the server made them. */
export const redoRelinks = (relinks: readonly Relink[], text: string): string =>
  relinks.reduce(
    (current, { plan, path }) => rewriteLinks(plan, [{ path, text: current }])[0]?.text ?? current,
    text,
  );

/** How many moves' rewrites are remembered: a note not sent for longer than that many keeps both. */
const MOVES_KEPT = 16;

/** The rewrites a client has seen the server make, learned from the change log it follows. */
export type RelinkLog = {
  /**
   * `entries` with `changes` applied (as `applyChanges`), remembering each
   * note the server rewrote for a move along the way. The file list a
   * client keeps must come through here for the log to know the plans.
   */
  readonly follow: (entries: readonly ListEntry[], changes: readonly ChangeEvent[]) => ListEntry[];
  /**
   * The rewrites that took a note from version `base` to `current`, oldest
   * first, when nothing else changed it in between; undefined otherwise,
   * or when they came before what this log remembers.
   */
  readonly between: (base: ServerVersion, current: ServerVersion) => readonly Relink[] | undefined;
  /** What the server's rewrite that made `version` wrote, when it is one this log remembers. */
  readonly rewrittenAs: (version: ServerVersion) => Written | undefined;
  /** The rewrites redone on the text that was written as `version`, which its writer's text still lacks. */
  readonly carried: (version: ServerVersion) => readonly Relink[];
  /** Remembers that `version` was written with `relinks` redone; forgets what `replaced` carried. */
  readonly carry: (
    version: ServerVersion,
    replaced: ServerVersion,
    relinks: readonly Relink[],
  ) => void;
};

type Rewrite = { readonly after: Written; readonly relink: Relink };

export const createRelinkLog = (): RelinkLog => {
  /** Each rewrite by the version it was made on. */
  const rewrites = new Map<ServerVersion, Rewrite>();
  /** The versions of the rewrites of each move remembered, oldest move first. */
  const moves: ServerVersion[][] = [];
  const carried = new Map<ServerVersion, readonly Relink[]>();

  const remember = (made: ServerVersion[]) => {
    moves.push(made);
    for (const version of moves.length > MOVES_KEPT ? (moves.shift() ?? []) : []) {
      rewrites.delete(version);
    }
  };

  return {
    follow: (entries, changes) => {
      const byPath = new Map<string, ListEntry>(entries.map((entry) => [entry.path, entry]));
      /** The last move, while the writes for its rewrites follow it. */
      let move:
        | {
            from: NotePath;
            to: NotePath;
            files: NotePath[];
            plan?: MovePlan;
            made: ServerVersion[];
          }
        | undefined;
      for (const change of changes) {
        if (change.type === "moveFile" || change.type === "moveFolder") {
          const files = [...byPath.values()].flatMap((entry) =>
            entry.kind === "file" ? [entry.path] : [],
          );
          move = { from: change.from, to: change.to, files, made: [] };
          remember(move.made);
        } else if (change.type === "write" && change.reason === "renameLinks" && move) {
          const before = byPath.get(change.path);
          if (before?.kind === "file") {
            const modifiedAt = change.modifiedAt ?? before.modifiedAt;
            move.plan ??= planServerMove(move.files, move.from, move.to);
            const path = isWithin(change.path, move.to)
              ? movedAlong(change.path, move.to, move.from)
              : change.path;
            rewrites.set(before.version, {
              // An older server's change has no time: the note keeps the one it had.
              after: {
                version: change.version,
                hash: change.hash,
                ...(modifiedAt === undefined ? {} : { modifiedAt }),
              },
              relink: { plan: move.plan, path },
            });
            move.made.push(before.version);
          }
        } else if (change.type !== "create" || change.entry.kind !== "folder") {
          move = undefined;
        }
        applyChange(byPath, change);
      }
      return [...byPath.values()];
    },
    between: (base, current) => {
      const relinks: Relink[] = [];
      let version = base;
      while (version !== current) {
        const rewrite = rewrites.get(version);
        if (rewrite === undefined) return undefined;
        relinks.push(rewrite.relink);
        version = rewrite.after.version;
      }
      return relinks;
    },
    rewrittenAs: (version) =>
      [...rewrites.values()].find(({ after }) => after.version === version)?.after,
    carried: (version) => carried.get(version) ?? [],
    carry: (version, replaced, relinks) => {
      carried.delete(replaced);
      if (relinks.length > 0) carried.set(version, relinks);
    },
  };
};

/**
 * Writes `text` to the note at `path`, based on version `expected`, making
 * on it first the rewrites redone on what was written as `expected`. On a
 * version conflict it brings `log` up to date (`catchUp`); if only the
 * server's rewrites for moves came between, it makes them on the text and
 * writes again on the version the note is at, else the conflict stands. A
 * text that is then what the server's rewrite wrote is not written again:
 * the note stays at the rewrite's version, its modification time kept.
 * A text the redone rewrites change keeps carrying them into later writes,
 * as its writer will not have them until it reads the note again.
 */
export const writeRedoingRelinks = async (
  server: ServerVault,
  log: RelinkLog,
  catchUp: () => Promise<unknown>,
  write: { readonly path: NotePath; readonly text: string; readonly expected: ServerVersion },
): AsyncResult<Written, VersionConflict | FileNotFound | TooLarge | RequestError> => {
  const carried = log.carried(write.expected);
  const sent = redoRelinks(carried, write.text);
  const written = await server.write(write.path, encodeUtf8(sent), write.expected);
  if (written._tag === "Ok") {
    log.carry(written.value.version, write.expected, carried);
    return written;
  }
  if (written.error._tag !== "VersionConflict") return written;
  const conflict = written.error;
  await catchUp();
  const relinks = log.between(write.expected, conflict.current);
  if (relinks === undefined) return err(conflict);
  const redone = redoRelinks(relinks, sent);
  const content = encodeUtf8(redone);
  const rewritten = log.rewrittenAs(conflict.current);
  const again =
    rewritten !== undefined && rewritten.hash === sha256Hex(content)
      ? ok(rewritten)
      : await server.write(write.path, content, conflict.current);
  if (again._tag === "Ok") {
    log.carry(
      again.value.version,
      write.expected,
      redone === sent ? carried : [...carried, ...relinks],
    );
  }
  return again;
};
