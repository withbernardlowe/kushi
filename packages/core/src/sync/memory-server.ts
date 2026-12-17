import { err, gen, match, ok, panic, type Result } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import {
  AlreadyExists,
  FileNotFound,
  FolderNotEmpty,
  foldersAbove,
  isNote,
  isWithin,
  movedAlong,
  type NotePath,
  parseNotePath,
} from "../core/vault/index.ts";
import {
  linkNamesIn,
  type MovePlan,
  type NoteToCheck,
  rewriteLinks,
} from "../editor/core/index.ts";
import {
  API_VERSION,
  type ChangeEvent,
  type ContentHash,
  type ListEntry,
  type RewrittenNote,
  type ServerVault,
  type ServerVersion,
  VersionConflict,
} from "./protocol.ts";
import { namesAMoveChanges, notesMovedBy, planServerMove } from "./server-move.ts";

/** What a vault on the memory server starts with: files (content by path) and empty folders. */
export type MemoryServerSeed = {
  readonly files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>;
  readonly folders?: readonly string[];
};

type StoredFile = {
  readonly content: Uint8Array<ArrayBuffer>;
  readonly version: ServerVersion;
  readonly hash: ContentHash;
};

const parsePath = (raw: string): NotePath =>
  match(parseNotePath(raw), {
    Ok: ({ value }) => value,
    Err: () => panic(`"${raw}" is not a path a memory server can hold`),
  });

/**
 * A vault on a Kushi server, kept in memory: the sync protocol without a
 * network, for the tests of the app, the CLI and the sync core.
 * Behaves like the real server (see `describeProtocolContract`).
 */
export const createMemoryServerVault = (seed: MemoryServerSeed): ServerVault => {
  // Versions count up across the vault, so no two versions of a file are alike.
  let lastVersion = 0;
  const files = new Map<NotePath, StoredFile>();
  const folders = new Set<NotePath>();
  /** The change log; a cursor is how many of its events a client has seen. */
  const log: ChangeEvent[] = [];

  const store = (path: NotePath, content: Uint8Array<ArrayBuffer>): StoredFile => {
    lastVersion += 1;
    // Copied, so a caller changing its array later does not change the file.
    const file = {
      content: content.slice(),
      version: String(lastVersion),
      hash: sha256Hex(content),
    };
    files.set(path, file);
    return file;
  };

  for (const [raw, content] of Object.entries(seed.files)) {
    const path = parsePath(raw);
    for (const folder of foldersAbove(path)) folders.add(folder);
    store(path, typeof content === "string" ? encodeUtf8(content) : content);
  }
  for (const raw of seed.folders ?? []) {
    const path = parsePath(raw);
    for (const folder of [...foldersAbove(path), path]) folders.add(folder);
  }

  /**
   * Ok with the folders above `path` that are missing, when nothing is at
   * `path` and no file stands where one of those folders should be.
   */
  const placeFor = (path: NotePath): Result<NotePath[], AlreadyExists | FileNotFound> => {
    if (files.has(path) || folders.has(path)) return err(new AlreadyExists(path));
    const above = foldersAbove(path);
    if (above.some((folder) => files.has(folder))) return err(new FileNotFound(path));
    return ok(above.filter((folder) => !folders.has(folder)));
  };

  /** Adds the folders, logging each as created. */
  const addFolders = (missing: readonly NotePath[]) => {
    for (const path of missing) {
      folders.add(path);
      log.push({ type: "create", entry: { kind: "folder", path } });
    }
  };

  /** A note's text, when it is a note in UTF-8. */
  const noteText = (path: NotePath): string | undefined => {
    const file = files.get(path);
    if (file === undefined || !isNote(path)) return undefined;
    const text = decodeUtf8(file.content);
    return text._tag === "Ok" ? text.value : undefined;
  };

  /**
   * The notes whose links `plan` may change, at their paths before it:
   * those that move, and those with a link named as a file that moves.
   */
  const notesToCheck = (plan: MovePlan): NoteToCheck[] => {
    const names = namesAMoveChanges(plan);
    const moving = new Set(notesMovedBy(plan));
    return [...files.keys()].flatMap((path) => {
      const text = noteText(path);
      if (text === undefined) return [];
      const named = [...linkNamesIn(text)].some((name) => names.has(name));
      return named || moving.has(path) ? [{ path, text }] : [];
    });
  };

  /** Moves everything at or inside `from` to `to`, logged as one move. */
  const moveEntries = (from: NotePath, to: NotePath, folder: boolean) => {
    for (const [path, file] of [...files].filter(([each]) => isWithin(each, from))) {
      files.delete(path);
      files.set(movedAlong(path, from, to), file);
    }
    for (const path of [...folders].filter((each) => isWithin(each, from))) {
      folders.delete(path);
      folders.add(movedAlong(path, from, to));
    }
    log.push({ type: folder ? "moveFolder" : "moveFile", from, to });
  };

  const entries = (): ListEntry[] => [
    ...[...folders].map((path): ListEntry => ({ kind: "folder", path })),
    ...[...files].map(([path, file]): ListEntry => ({
      kind: "file",
      path,
      version: file.version,
      hash: file.hash,
    })),
  ];

  return {
    apiVersion: async () => ok(API_VERSION),
    list: async () => ok({ entries: entries(), cursor: String(log.length) }),
    changesSince: async (cursor) => {
      const seen = Number(cursor);
      if (!Number.isInteger(seen) || seen < 0 || seen > log.length) {
        return panic(`"${cursor}" is not a cursor this memory server gave`);
      }
      return ok({ changes: log.slice(seen), cursor: String(log.length) });
    },
    read: async (path) => {
      const file = files.get(path);
      if (file === undefined) return err(new FileNotFound(path));
      return ok({ content: file.content.slice(), version: file.version, hash: file.hash });
    },
    write: async (path, content, expected) => {
      const file = files.get(path);
      if (file === undefined) return err(new FileNotFound(path));
      if (file.version !== expected) return err(new VersionConflict(path, file.version));
      const { version, hash } = store(path, content);
      log.push({ type: "write", path, version, hash, reason: "edit" });
      return ok({ version, hash });
    },
    create: async (path, content) =>
      gen(function* () {
        addFolders(yield* placeFor(path));
        const { version, hash } = store(path, content);
        log.push({ type: "create", entry: { kind: "file", path, version, hash } });
        return { version, hash };
      }),
    createFolder: async (path) =>
      gen(function* () {
        addFolders([...(yield* placeFor(path)), path]);
      }),
    deleteFile: async (path, expected) => {
      const file = files.get(path);
      if (file === undefined) return err(new FileNotFound(path));
      if (file.version !== expected) return err(new VersionConflict(path, file.version));
      files.delete(path);
      log.push({ type: "delete", path });
      return ok(undefined);
    },
    move: async (from, to, options) => {
      if (to !== from && isWithin(to, from)) return panic(`Moving "${from}" inside itself`);
      const file = files.get(from);
      const folder = folders.has(from);
      if (file === undefined && (!folder || options.expected !== undefined)) {
        return err(new FileNotFound(from));
      }
      if (
        file !== undefined &&
        options.expected !== undefined &&
        file.version !== options.expected
      ) {
        return err(new VersionConflict(from, file.version));
      }
      const place = placeFor(to);
      if (place._tag === "Err") return place;
      const plan = planServerMove([...files.keys()], from, to);
      const toCheck = options.links === "rewrite" ? notesToCheck(plan) : [];
      addFolders(place.value);
      moveEntries(from, to, folder);
      const rewritten = rewriteLinks(plan, toCheck).map((rewrite): RewrittenNote => {
        const path = plan.moves.get(rewrite.path) ?? rewrite.path;
        const { version, hash } = store(path, encodeUtf8(rewrite.text));
        log.push({ type: "write", path, version, hash, reason: "renameLinks" });
        return { path, version, hash };
      });
      return ok({ rewritten });
    },
    deleteFolder: async (path) => {
      if (!folders.has(path)) return err(new FileNotFound(path));
      const inside = (entry: NotePath) => isWithin(entry, path) && entry !== path;
      if ([...files.keys(), ...folders].some(inside)) return err(new FolderNotEmpty(path));
      folders.delete(path);
      log.push({ type: "delete", path });
      return ok(undefined);
    },
  };
};
