import { err, match, ok, panic } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import {
  FileNotFound,
  FolderNotEmpty,
  foldersAbove,
  isWithin,
  type NotePath,
  parseNotePath,
} from "../core/vault/index.ts";
import { type LocalEntry, type LocalFolder, LocalChanged } from "./local-folder.ts";
import type { ContentHash } from "./protocol.ts";

/** A local folder in memory, with what tests need to look inside it. */
export type MemoryLocalFolder = LocalFolder & {
  /** Every file's text by path. */
  readonly files: () => Record<string, string>;
  /** The hash of the file at `path`, undefined when there is none. */
  readonly hashOf: (path: NotePath) => ContentHash | undefined;
};

/**
 * A local folder kept in memory, for the tests of the mirror. Seeded with
 * files (text by path).
 */
export const createMemoryLocalFolder = (
  seed: Readonly<Record<string, string>>,
  options: { readonly caseSensitive?: boolean } = {},
): MemoryLocalFolder => {
  const files = new Map<NotePath, Uint8Array<ArrayBuffer>>();
  const folders = new Set<NotePath>();

  const put = (path: NotePath, content: Uint8Array<ArrayBuffer>) => {
    for (const folder of foldersAbove(path)) folders.add(folder);
    files.set(path, content.slice());
  };
  for (const [raw, text] of Object.entries(seed)) {
    const parsed = parseNotePath(raw);
    if (parsed._tag === "Err") return panic(`"${raw}" is not a path`);
    put(parsed.value, encodeUtf8(text));
  }

  const hashOf = (path: NotePath): ContentHash | undefined => {
    const content = files.get(path);
    return content === undefined ? undefined : sha256Hex(content);
  };

  return {
    caseSensitive: options.caseSensitive ?? true,
    files: () =>
      Object.fromEntries(
        [...files].map(([path, content]) => [
          path,
          match(decodeUtf8(content), {
            Ok: ({ value }) => value,
            Err: () => panic(`${path} is not UTF-8`),
          }),
        ]),
      ),
    hashOf,
    list: async () =>
      ok([
        ...[...folders].map((path): LocalEntry => ({ kind: "folder", path })),
        ...[...files].map(([path, content]): LocalEntry => ({
          kind: "file",
          path,
          hash: sha256Hex(content),
        })),
      ]),
    read: async (path) => {
      const content = files.get(path);
      return content === undefined ? err(new FileNotFound(path)) : ok(content.slice());
    },
    write: async (path, content, expected) => {
      if (hashOf(path) !== expected) return err(new LocalChanged(path));
      put(path, content);
      return ok(undefined);
    },
    deleteFile: async (path, expected) => {
      const current = hashOf(path);
      if (current === undefined) return ok(undefined);
      if (current !== expected) return err(new LocalChanged(path));
      files.delete(path);
      return ok(undefined);
    },
    createFolder: async (path) => {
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
