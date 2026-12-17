// A Local Copy's own files in its folder, through File System Access: the
// binding and the sync state in `.kushi/local/`, in the CLI's format
// (`@kushi/core/sync/local-state.ts`), and whether the folder holds anything
// else yet.
import { type AsyncResult, err, fromPromise, ok, tryCatch } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { LOCAL_STATE_FOLDER } from "@kushi/core/sync/excluded-paths.ts";
import { LocalFolderFailed } from "@kushi/core/sync/local-folder.ts";
import {
  EMPTY_LOCAL_SYNC_STATE,
  LOCAL_BINDING_PATH,
  LOCAL_SYNC_STATE_PATH,
  type LocalBinding,
  type LocalSyncState,
  localStateText,
  parseLocalBinding,
  parseLocalSyncState,
} from "@kushi/core/sync/local-state.ts";

const isMissing = (cause: unknown): boolean =>
  cause instanceof DOMException &&
  (cause.name === "NotFoundError" || cause.name === "TypeMismatchError");

/** The text of the file at `path` under `root`; undefined when there is none. */
const readText = async (
  root: FileSystemDirectoryHandle,
  path: string,
): AsyncResult<string | undefined, LocalFolderFailed> => {
  const bytes = await fromPromise(
    async () => {
      const segments = path.split("/");
      const name = segments.pop() ?? "";
      let folder = root;
      for (const segment of segments) folder = await folder.getDirectoryHandle(segment);
      return new Uint8Array(
        await (await (await folder.getFileHandle(name)).getFile()).arrayBuffer(),
      );
    },
    (cause) => cause,
  );
  if (bytes._tag === "Err") {
    return isMissing(bytes.error) ? ok(undefined) : err(new LocalFolderFailed(path, bytes.error));
  }
  const text = decodeUtf8(bytes.value);
  return text._tag === "Ok" ? ok(text.value) : err(new LocalFolderFailed(path, text.error));
};

/** The JSON in the file at `path` under `root`; undefined when there is none or it is not JSON. */
const readJson = async (
  root: FileSystemDirectoryHandle,
  path: string,
): AsyncResult<unknown, LocalFolderFailed> => {
  const text = await readText(root, path);
  if (text._tag === "Err" || text.value === undefined) return text;
  const source = text.value;
  const parsed = tryCatch(
    (): unknown => JSON.parse(source),
    (cause) => new LocalFolderFailed(path, cause),
  );
  return ok(parsed._tag === "Ok" ? parsed.value : undefined);
};

/**
 * Writes `text` to the file at `path` under `root`, making the folders above
 * it. `createWritable` writes to a swap file and swaps it in when closed, so
 * no program reads half the file.
 */
const writeText = (
  root: FileSystemDirectoryHandle,
  path: string,
  text: string,
): AsyncResult<void, LocalFolderFailed> =>
  fromPromise(
    async () => {
      const segments = path.split("/");
      const name = segments.pop() ?? "";
      let folder = root;
      for (const segment of segments) {
        folder = await folder.getDirectoryHandle(segment, { create: true });
      }
      const writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
      await writable.write(text);
      await writable.close();
    },
    (cause) => new LocalFolderFailed(path, cause),
  );

/** The vault `root` is bound to; undefined when it is bound to none. */
export const readBinding = async (
  root: FileSystemDirectoryHandle,
): AsyncResult<LocalBinding | undefined, LocalFolderFailed> => {
  const json = await readJson(root, LOCAL_BINDING_PATH);
  return json._tag === "Err" ? json : ok(parseLocalBinding(json.value));
};

export const writeBinding = (root: FileSystemDirectoryHandle, binding: LocalBinding) =>
  writeText(root, LOCAL_BINDING_PATH, localStateText(binding));

/** Where `root`'s last sync left off; the empty state before its first one. */
export const readSyncState = async (
  root: FileSystemDirectoryHandle,
): AsyncResult<LocalSyncState, LocalFolderFailed> => {
  const json = await readJson(root, LOCAL_SYNC_STATE_PATH);
  return json._tag === "Err" ? json : ok(parseLocalSyncState(json.value) ?? EMPTY_LOCAL_SYNC_STATE);
};

export const writeSyncState = (root: FileSystemDirectoryHandle, state: LocalSyncState) =>
  writeText(root, LOCAL_SYNC_STATE_PATH, localStateText(state));

/**
 * Deletes `.kushi/local/` in `root`, the binding and the sync state, so the
 * folder is an ordinary folder again (停止同步); the rest of `.kushi/` stays.
 * Already gone is fine.
 */
export const removeLocalState = async (
  root: FileSystemDirectoryHandle,
): AsyncResult<void, LocalFolderFailed> => {
  const [parent = "", name = ""] = LOCAL_STATE_FOLDER.split("/");
  const removed = await fromPromise(
    async () => (await root.getDirectoryHandle(parent)).removeEntry(name, { recursive: true }),
    (cause) => cause,
  );
  return removed._tag === "Ok" || isMissing(removed.error)
    ? ok(undefined)
    : err(new LocalFolderFailed(LOCAL_STATE_FOLDER, removed.error));
};

/** What the system leaves in a folder that nobody put there. */
const SYSTEM_FILES: ReadonlySet<string> = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

/**
 * Whether `root` holds nothing but Kushi's own state and what the system
 * leaves: a folder the vault can be downloaded into.
 */
export const isEmptyFolder = (
  root: FileSystemDirectoryHandle,
): AsyncResult<boolean, LocalFolderFailed> =>
  fromPromise(
    async () => {
      const kushiFolder = LOCAL_STATE_FOLDER.split("/")[0];
      for await (const handle of root.values()) {
        if (handle.name !== kushiFolder && !SYSTEM_FILES.has(handle.name)) return false;
      }
      return true;
    },
    (cause) => new LocalFolderFailed(root.name, cause),
  );

/** The folder picker failed, other than by being closed. */
export class PickerFailed {
  readonly _tag = "PickerFailed";
  constructor(readonly cause: unknown) {}
}

/** The picker closed without a folder. */
class PickerCancelled {
  readonly _tag = "PickerCancelled";
}

/**
 * What came of picking a folder for a Local Copy: a folder ready to sync,
 * bound to the vault; the picker closed; or a folder holding other files,
 * or bound to another vault, left as it was.
 */
export type PickedFolder =
  | { readonly _tag: "Ready"; readonly folder: FileSystemDirectoryHandle }
  | { readonly _tag: "Cancelled" }
  | { readonly _tag: "NotEmpty"; readonly folder: string };

/**
 * Asks for a folder to sync the vault `binding` names to. A folder already
 * bound to it (by `kushi init`, or by this app) is taken as it is; an empty
 * one is bound to it. Anything else is NotEmpty, and stays untouched.
 */
export const pickLocalCopyFolder = async (
  show: NonNullable<Window["showDirectoryPicker"]>,
  binding: LocalBinding,
): AsyncResult<PickedFolder, PickerFailed | LocalFolderFailed> => {
  const picked = await fromPromise(
    () => show({ mode: "readwrite" }),
    (cause) =>
      cause instanceof DOMException && cause.name === "AbortError"
        ? new PickerCancelled()
        : new PickerFailed(cause),
  );
  if (picked._tag === "Err") {
    const error = picked.error;
    return error._tag === "PickerCancelled" ? ok({ _tag: "Cancelled" }) : err(error);
  }
  const folder = picked.value;
  const bound = await readBinding(folder);
  if (bound._tag === "Err") return bound;
  if (bound.value !== undefined) {
    const same = bound.value.server === binding.server && bound.value.vault === binding.vault;
    return ok(same ? { _tag: "Ready", folder } : { _tag: "NotEmpty", folder: folder.name });
  }
  const empty = await isEmptyFolder(folder);
  if (empty._tag === "Err") return empty;
  if (!empty.value) return ok({ _tag: "NotEmpty", folder: folder.name });
  const written = await writeBinding(folder, binding);
  return written._tag === "Err" ? written : ok({ _tag: "Ready", folder });
};
