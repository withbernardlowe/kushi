// The Kushi server adapter (Kushi 伺服器轉接器): a vault on a Kushi server, read
// and written through the sync protocol. Only the file list is kept on the
// device; a note's text is downloaded when it is opened, an attachment's
// bytes when they are used. Beyond the `Vault` minimum it offers moving a
// folder in one step and renaming with links, done by the server.
import {
  AlreadyExists,
  ChangedOutside,
  FileNotFound,
  type FileVersion,
  FolderNotEmpty,
  foldersAbove,
  isDotEntry,
  nameOf,
  type NotePath,
  NotUtf8,
  type Vault,
  VaultAccessFailed,
  type VaultEntry,
  type VaultFolder,
} from "@kushi/core/core/vault/index.ts";
import { type AsyncResult, err, ok, unreachable } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  type Capabilities,
  createRelinkLog,
  type Cursor,
  type ListEntry,
  type MoveOptions,
  type RequestError,
  type ServerVault,
  type VaultAdapter,
  type VersionConflict,
  writeRedoingRelinks,
} from "@kushi/core/sync/index.ts";

/** A request that could not be made or was refused: the vault cannot be reached. */
const accessFailed = (error: RequestError) => new VaultAccessFailed(error);

/** Whether `path` is a dot entry or inside one, so the vault leaves it out. */
const isHidden = (path: NotePath): boolean => path.split("/").some(isDotEntry);

type MutableFolder = { readonly entry: VaultFolder; readonly children: VaultEntry[] };

/** The file list as the nested tree `listTree` gives, dot entries and what is inside them left out. */
const treeOf = (entries: readonly ListEntry[]): VaultEntry[] => {
  const top: VaultEntry[] = [];
  const folders = new Map<NotePath, MutableFolder>();
  const childrenOf = (path: NotePath): VaultEntry[] => {
    const above = foldersAbove(path).at(-1);
    return above === undefined ? top : folderAt(above).children;
  };
  const folderAt = (path: NotePath): MutableFolder => {
    const known = folders.get(path);
    if (known !== undefined) return known;
    const children: VaultEntry[] = [];
    const folder = {
      entry: { kind: "folder", name: nameOf(path), path, children },
      children,
    } as const;
    folders.set(path, folder);
    childrenOf(path).push(folder.entry);
    return folder;
  };
  for (const entry of entries) {
    if (isHidden(entry.path)) continue;
    if (entry.kind === "folder") folderAt(entry.path);
    else childrenOf(entry.path).push({ kind: "file", name: nameOf(entry.path), path: entry.path });
  }
  return top;
};

const versionOf = (token: string): FileVersion => ({ token });

/** A write's own refusal, as the vault names it. */
const writeError = (error: VersionConflict | FileNotFound | RequestError) => {
  switch (error._tag) {
    case "VersionConflict":
      return new ChangedOutside(error.path);
    case "FileNotFound":
      return error;
    case "Forbidden":
    case "IncompatibleApiVersion":
    case "ServerUnreachable":
      return accessFailed(error);
    default:
      return unreachable(error);
  }
};

const createError = (error: AlreadyExists | FileNotFound | RequestError) =>
  error._tag === "AlreadyExists" || error._tag === "FileNotFound" ? error : accessFailed(error);

/** A move's own refusal, as the vault names it. */
const moveError = (error: VersionConflict | AlreadyExists | FileNotFound | RequestError) =>
  error._tag === "AlreadyExists" ? error : writeError(error);

/**
 * The vault `name` on a Kushi server, through `server`, with the
 * capabilities the server adds. The file list stays on the device and is
 * brought up to date from the server's change log each time the vault is
 * listed. A write that finds the note changed only by the server rewriting
 * its links for a rename makes the same rewrites and is sent again.
 */
export const kushiServerVault = (name: string, server: ServerVault): VaultAdapter => {
  let listed: { entries: ListEntry[]; cursor: Cursor } | undefined;
  const relinks = createRelinkLog();

  /** The file list as the server holds it now: listed the first time, followed by changes after. */
  const refresh = async (): AsyncResult<readonly ListEntry[], VaultAccessFailed> => {
    if (listed === undefined) {
      const listing = await server.list();
      if (listing._tag === "Err") return err(accessFailed(listing.error));
      listed = { entries: [...listing.value.entries], cursor: listing.value.cursor };
      return ok(listed.entries);
    }
    const changes = await server.changesSince(listed.cursor);
    if (changes._tag === "Err") return err(accessFailed(changes.error));
    listed = {
      entries: relinks.follow(listed.entries, changes.value.changes),
      cursor: changes.value.cursor,
    };
    return ok(listed.entries);
  };

  const readFile = async (path: NotePath) => {
    const read = await server.read(path);
    if (read._tag === "Ok") return read;
    return err(read.error._tag === "FileNotFound" ? read.error : accessFailed(read.error));
  };

  const move = async (from: NotePath, to: NotePath, options: MoveOptions) => {
    const moved = await server.move(from, to, options);
    return moved._tag === "Err" ? err(moveError(moved.error)) : moved;
  };

  const capabilities: Capabilities = {
    moveFolder: async (from, to) => {
      const moved = await move(from, to, { links: "keep" });
      return moved._tag === "Err" ? moved : ok(undefined);
    },
    renameWithLinks: async (from, to) => {
      const moved = await move(from, to, { links: "rewrite" });
      return moved._tag === "Err"
        ? moved
        : ok({ rewritten: moved.value.rewritten.map((note) => note.path) });
    },
  };

  const vault: Vault = {
    name,
    listTree: async () => {
      const entries = await refresh();
      return entries._tag === "Err" ? entries : ok(treeOf(entries.value));
    },
    readNote: async (path) => {
      const read = await readFile(path);
      if (read._tag === "Err") return read;
      const text = decodeUtf8(read.value.content);
      if (text._tag === "Err") return err(new NotUtf8(path));
      return ok({ text: text.value, version: versionOf(read.value.version) });
    },
    readBytes: async (path) => {
      const read = await readFile(path);
      return read._tag === "Err" ? read : ok(read.value.content);
    },
    writeNote: async (path, text, expected) => {
      const written = await writeRedoingRelinks(server, relinks, refresh, {
        path,
        text,
        expected: expected.token,
      });
      return written._tag === "Err"
        ? err(writeError(written.error))
        : ok(versionOf(written.value.version));
    },
    createNote: async (path, text) => {
      const created = await server.create(path, encodeUtf8(text));
      return created._tag === "Err"
        ? err(createError(created.error))
        : ok(versionOf(created.value.version));
    },
    readVersion: async (path) => {
      const entries = await refresh();
      if (entries._tag === "Err") return entries;
      const entry = entries.value.find((listedEntry) => listedEntry.path === path);
      return entry?.kind === "file" ? ok(versionOf(entry.version)) : err(new FileNotFound(path));
    },
    moveFile: async (from, to, expected) => {
      const moved = await move(from, to, { links: "keep", expected: expected.token });
      return moved._tag === "Err" ? moved : ok(undefined);
    },
    createFolder: async (path) => {
      const created = await server.createFolder(path);
      return created._tag === "Err" ? err(createError(created.error)) : ok(undefined);
    },
    removeEmptyFolder: async (path) => {
      const removed = await server.deleteFolder(path);
      if (removed._tag === "Ok") return ok(undefined);
      const error = removed.error;
      return err(
        error instanceof FolderNotEmpty || error instanceof FileNotFound
          ? error
          : accessFailed(error),
      );
    },
  };
  return { vault, capabilities };
};
