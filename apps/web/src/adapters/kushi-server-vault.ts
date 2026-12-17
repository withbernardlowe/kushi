// The Kushi server adapter (Kushi 伺服器轉接器): a vault on a Kushi server, read
// and written through the sync protocol. Only the file list is kept on the
// device; a note's text is downloaded when it is opened, an attachment's
// bytes when they are used. Beyond the `Vault` minimum it has the `watch`
// capability: the server pushes what other devices change (即時推送); and
// moving a folder in one step and renaming with links, done by the server.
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
  type ChangeEvent,
  createRelinkLog,
  type Cursor,
  followChanges,
  type MoveOptions,
  writeRedoingRelinks,
  type Unsubscribe,
  type VaultAdapter,
  type ListEntry,
  type RequestError,
  type ServerVault,
  type VersionConflict,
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

/** The paths a change touches. */
const pathsOf = (event: ChangeEvent): NotePath[] => {
  switch (event.type) {
    case "write":
    case "delete":
      return [event.path];
    case "create":
      return [event.entry.path];
    case "moveFile":
    case "moveFolder":
      return [event.from, event.to];
    default:
      return unreachable(event);
  }
};

/** The version a change gives a file, when it gives one. */
const versionGiven = (event: ChangeEvent): string | undefined =>
  event.type === "write"
    ? event.version
    : event.type === "create" && event.entry.kind === "file"
      ? event.entry.version
      : undefined;

/** How long to wait before connecting again: longer each time, a minute at most. */
const backOff = (attempt: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 60_000)));

export type KushiServerAdapterOptions = {
  /** Waits before connecting again after the live connection dropped; tests hold it. */
  readonly reconnectWait?: (attempt: number) => Promise<void>;
};

/**
 * The vault `name` on a Kushi server, through `server`. The file list stays
 * on the device and is brought up to date from the server's change log each
 * time the vault is listed.
 */
export const kushiServerVault = (name: string, server: ServerVault): Vault =>
  kushiServerAdapter(name, server).vault;

/**
 * The vault `name` on a Kushi server, with its capabilities. `watch` tells
 * of each path another device changes, as the server pushes it; what this
 * device wrote itself is left out. `renameWithLinks` and `moveFolder` move
 * on the server in one step. A write that finds the note changed only by
 * the server rewriting its links for a rename makes the same rewrites and
 * is sent again (衝突時重做改寫連結).
 */
export const kushiServerAdapter = (
  name: string,
  server: ServerVault,
  options: KushiServerAdapterOptions = {},
): VaultAdapter => {
  let listed: { entries: ListEntry[]; cursor: Cursor } | undefined;
  const relinks = createRelinkLog();
  /** The versions this device wrote, until the server pushes them back. */
  const ours = new Set<string>();
  /**
   * The writes and creates on their way. The server may push a change
   * before the request that made it has its answer: what is pushed waits
   * for them, so this device's own changes are known as its own.
   */
  const sending = new Set<Promise<unknown>>();
  const sent = <T>(request: Promise<T>): Promise<T> => {
    sending.add(request);
    void request.finally(() => sending.delete(request));
    return request;
  };
  const wrote = (version: string) => {
    ours.add(version);
    return versionOf(version);
  };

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

  /** Where to follow the change log from: where the file list is, listed first if need be. */
  const followFrom = async (): Promise<Cursor | undefined> => {
    if (listed === undefined) await refresh();
    return listed?.cursor;
  };

  const watch = (onChange: (path: NotePath) => void): Unsubscribe => {
    let stopped = false;
    let unfollow: Unsubscribe | undefined;
    void followFrom().then((cursor) => {
      // Not listed: the vault cannot be reached now, and coming back lists it again.
      if (stopped || cursor === undefined) return;
      unfollow = followChanges(
        server,
        cursor,
        (changes) =>
          void Promise.allSettled([...sending]).then(() => {
            if (stopped) return;
            for (const event of changes.changes) {
              const version = versionGiven(event);
              if (version !== undefined && ours.delete(version)) continue;
              for (const path of pathsOf(event)) onChange(path);
            }
          }),
        { wait: options.reconnectWait ?? backOff },
      );
    });
    return () => {
      stopped = true;
      unfollow?.();
    };
  };

  const move = async (from: NotePath, to: NotePath, how: MoveOptions) => {
    const moved = await server.move(from, to, how);
    if (moved._tag === "Err") return err(moveError(moved.error));
    for (const note of moved.value.rewritten) wrote(note.version);
    return moved;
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
      const written = await sent(
        writeRedoingRelinks(server, relinks, refresh, { path, text, expected: expected.token }),
      );
      return written._tag === "Err"
        ? err(writeError(written.error))
        : ok(wrote(written.value.version));
    },
    createNote: async (path, text) => {
      const created = await sent(server.create(path, encodeUtf8(text)));
      return created._tag === "Err"
        ? err(createError(created.error))
        : ok(wrote(created.value.version));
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
  return {
    vault,
    capabilities: {
      watch,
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
    },
  };
};
