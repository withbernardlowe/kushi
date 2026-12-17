import { err, match, ok, panic } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import {
  FileNotFound,
  FolderNotEmpty,
  foldersAbove,
  isWithin,
  movedAlong,
  type NotePath,
  parseNotePath,
} from "../core/vault/index.ts";
import { LOCAL_STATE_FOLDER } from "./excluded-paths.ts";
import { CannotHoldName, type LocalEntry, type LocalFolder, LocalChanged } from "./local-folder.ts";
import type { ContentHash } from "./protocol.ts";

/** A local folder in memory, with what tests need to look inside it. */
export type MemoryLocalFolder = LocalFolder & {
  /** Every file's text by path, spelled as stored (a seeded name may be in NFD). */
  readonly files: () => Record<string, string>;
  /** The hash of the file at `path`, undefined when there is none. */
  readonly hashOf: (path: NotePath) => ContentHash | undefined;
};

/**
 * A local folder kept in memory, for the tests of the mirror. Seeded with
 * files (text by path). A seeded name in NFD is listed in NFC, as on disk,
 * and keeps its own spelling while it is written to.
 */
export const createMemoryLocalFolder = (
  seed: Readonly<Record<string, string>>,
  options: { readonly caseSensitive?: boolean } = {},
): MemoryLocalFolder => {
  const files = new Map<NotePath, Uint8Array<ArrayBuffer>>();
  const folders = new Set<NotePath>();
  /** A file's name as stored, where it is not its path (NFD where the path is NFC). */
  const spelling = new Map<NotePath, string>();

  const put = (path: NotePath, content: Uint8Array<ArrayBuffer>) => {
    for (const folder of foldersAbove(path)) folders.add(folder);
    files.set(path, content.slice());
  };
  for (const [raw, text] of Object.entries(seed)) {
    const parsed = parseNotePath(raw.normalize("NFC"));
    if (parsed._tag === "Err") return panic(`"${raw}" is not a path`);
    put(parsed.value, encodeUtf8(text));
    if (raw !== parsed.value) spelling.set(parsed.value, raw);
  }

  /** A file standing where a folder above `path` should be. */
  const fileAbove = (path: NotePath): NotePath | undefined =>
    foldersAbove(path).find((folder) => files.has(folder));

  const hashOf = (path: NotePath): ContentHash | undefined => {
    const content = files.get(path);
    return content === undefined ? undefined : sha256Hex(content);
  };

  return {
    caseSensitive: options.caseSensitive ?? true,
    files: () =>
      Object.fromEntries(
        [...files].map(([path, content]) => [
          spelling.get(path) ?? path,
          match(decodeUtf8(content), {
            Ok: ({ value }) => value,
            Err: () => panic(`${path} is not UTF-8`),
          }),
        ]),
      ),
    hashOf,
    list: async () =>
      ok(
        [
          ...[...folders].map((path): LocalEntry => ({ kind: "folder", path })),
          ...[...files].map(([path, content]): LocalEntry => ({
            kind: "file",
            path,
            hash: sha256Hex(content),
          })),
        ].filter(
          (entry) =>
            entry.path !== LOCAL_STATE_FOLDER && !entry.path.startsWith(`${LOCAL_STATE_FOLDER}/`),
        ),
      ),
    read: async (path) => {
      const content = files.get(path);
      return content === undefined ? err(new FileNotFound(path)) : ok(content.slice());
    },
    write: async (path, content, expected) => {
      if (folders.has(path) || hashOf(path) !== expected) return err(new LocalChanged(path));
      const blocked = fileAbove(path);
      if (blocked !== undefined) return err(new CannotHoldName(path, `${blocked} is a file`));
      put(path, content);
      return ok(undefined);
    },
    deleteFile: async (path, expected) => {
      const current = hashOf(path);
      if (current === undefined) return ok(undefined);
      if (current !== expected) return err(new LocalChanged(path));
      files.delete(path);
      spelling.delete(path);
      return ok(undefined);
    },
    rename: async (from, to, expected) => {
      if (files.has(to) || folders.has(to)) return err(new LocalChanged(to));
      const blocked = fileAbove(to);
      if (blocked !== undefined) return err(new CannotHoldName(to, `${blocked} is a file`));
      if (expected !== undefined) {
        const content = files.get(from);
        if (content === undefined || hashOf(from) !== expected) return err(new LocalChanged(from));
        files.delete(from);
        spelling.delete(from);
        put(to, content);
        return ok(undefined);
      }
      if (!folders.has(from)) return err(new LocalChanged(from));
      for (const folder of foldersAbove(to)) folders.add(folder);
      for (const folder of [...folders]) {
        if (!isWithin(folder, from)) continue;
        folders.delete(folder);
        folders.add(movedAlong(folder, from, to));
      }
      for (const [path, content] of [...files]) {
        if (!isWithin(path, from)) continue;
        files.delete(path);
        spelling.delete(path);
        files.set(movedAlong(path, from, to), content);
      }
      return ok(undefined);
    },
    createFolder: async (path) => {
      const blocked = files.has(path) ? path : fileAbove(path);
      if (blocked !== undefined) return err(new CannotHoldName(path, `${blocked} is a file`));
      for (const folder of [...foldersAbove(path), path]) folders.add(folder);
      return ok(undefined);
    },
    deleteFolder: async (path) => {
      const inside = (entry: NotePath) => entry !== path && isWithin(entry, path);
      if ([...files.keys(), ...folders].some(inside)) return err(new FolderNotEmpty(path));
      folders.delete(path);
      return ok(undefined);
    },
  };
};
