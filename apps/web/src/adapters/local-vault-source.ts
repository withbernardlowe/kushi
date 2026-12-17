import { type AsyncResult, err, fromPromise, match, ok } from "@kushi/core/lib/result/index.ts";
import { fileSystemVault } from "./file-system-vault.ts";
import type { HandleMemory, Remembered } from "./handle-memory.ts";
import {
  type OpenOutcome,
  OpenFailed,
  type ResumeOutcome,
  type VaultList,
  type VaultSource,
  type VaultStart,
} from "./vault-source.ts";

type ReadWrite = { readonly mode: "readwrite" };

declare global {
  interface Window {
    /** File System Access: Chromium has it, other browsers do not. */
    showDirectoryPicker?: (options: {
      mode: "read" | "readwrite";
    }) => Promise<FileSystemDirectoryHandle>;
  }

  interface FileSystemHandle {
    /** File System Access permissions: Chromium has them; OPFS in Firefox does not. */
    queryPermission?: (descriptor: ReadWrite) => Promise<PermissionState>;
    requestPermission?: (descriptor: ReadWrite) => Promise<PermissionState>;
  }
}

/** The part of `window` local mode needs, bound to it; undefined where the browser lacks it. */
export type DirectoryPicker = {
  readonly showDirectoryPicker: Window["showDirectoryPicker"] | undefined;
};

/** The picker closed without a folder. */
class PickerCancelled {
  readonly _tag = "PickerCancelled";
}

/** Asking the browser about permission threw, e.g. outside a user gesture. */
class PermissionAskFailed {
  readonly _tag = "PermissionAskFailed";
  constructor(readonly cause: unknown) {}
}

/** The folder could not be read: deleted or moved since it was picked. */
class FolderGone {
  readonly _tag = "FolderGone";
  constructor(readonly cause: unknown) {}
}

const READ_WRITE: ReadWrite = { mode: "readwrite" };

/**
 * Asks the browser for permission to `handle`, through `ask` (query or
 * request); a handle with no permission API is one the browser lets Kushi
 * use as it is, and a question that fails counts as refused.
 */
const permission = async (
  ask: () => Promise<PermissionState | undefined> | undefined,
): Promise<PermissionState> =>
  match(
    await fromPromise(
      async () => (await ask()) ?? "granted",
      (cause) => new PermissionAskFailed(cause),
    ),
    {
      Ok: ({ value }) => value,
      Err: () => "denied" as const,
    },
  );

/** Whether the folder is still there: deleted or moved, reading it fails. */
const isThere = async (handle: FileSystemDirectoryHandle): Promise<boolean> =>
  match(
    await fromPromise(
      () => handle.values().next(),
      (cause) => new FolderGone(cause),
    ),
    { Ok: () => true, Err: () => false },
  );

/** What the memory recalls; storage that will not answer is as if nothing was remembered. */
const recallFrom = async (memory: HandleMemory): Promise<Remembered> =>
  match(await memory.recall(), {
    Ok: ({ value }) => value,
    Err: () => ({ folders: [], last: undefined }),
  });

/**
 * Local mode (本機模式): folders on this computer, picked through File
 * System Access, and remembered in `memory` so later visits come back to
 * them. Whether it is possible is decided by the feature, never by the
 * browser's name, so a Chromium with it switched off (Brave) is
 * unsupported too.
 */
export const localVaultSource = (picker: DirectoryPicker, memory: HandleMemory): VaultSource => {
  const canOpenFolders = picker.showDirectoryPicker !== undefined;

  const listOf = (remembered: Remembered): VaultList => ({
    canOpenFolders,
    folders: remembered.folders.map(({ id, handle }) => ({ id, name: handle.name })),
  });

  return {
    start: async (): Promise<VaultStart> => {
      const remembered = await recallFrom(memory);
      const handle = remembered.folders.find((folder) => folder.id === remembered.last)?.handle;
      if (canOpenFolders && handle !== undefined) {
        const access = await permission(() => handle.queryPermission?.(READ_WRITE));
        if (access === "granted" && (await isThere(handle))) {
          return { _tag: "Ready", vault: fileSystemVault(handle) };
        }
      }
      return { _tag: "List", list: listOf(remembered) };
    },
    list: async () => listOf(await recallFrom(memory)),
    openFolder: async (id): Promise<ResumeOutcome> => {
      const handle = (await recallFrom(memory)).folders.find((folder) => folder.id === id)?.handle;
      if (handle === undefined) return { _tag: "Gone" };
      // Chrome asks only inside a user gesture; without one it throws.
      const allowed =
        (await permission(() => handle.queryPermission?.(READ_WRITE))) === "granted" ||
        (await permission(() => handle.requestPermission?.(READ_WRITE))) === "granted";
      if (!allowed) return { _tag: "Denied" };
      if (!(await isThere(handle))) {
        await memory.forget(id);
        return { _tag: "Gone" };
      }
      // Not remembering only costs starting on the list next time: the folder still opens.
      await memory.remember(handle);
      return { _tag: "Resumed", vault: fileSystemVault(handle) };
    },
    open: async (): AsyncResult<OpenOutcome, OpenFailed> => {
      const show = picker.showDirectoryPicker;
      if (show === undefined) return ok({ _tag: "Cancelled" });
      const picked = await fromPromise(
        () => show({ mode: "readwrite" }),
        (cause) =>
          cause instanceof DOMException && cause.name === "AbortError"
            ? new PickerCancelled()
            : new OpenFailed(cause),
      );
      return match(picked, {
        Ok: async ({ value: handle }) => {
          // Not remembering only costs picking it again: the folder still opens.
          await memory.remember(handle);
          return ok({ _tag: "Opened", vault: fileSystemVault(handle) } as const);
        },
        Err: async ({ error }) =>
          match(error, {
            PickerCancelled: () => ok({ _tag: "Cancelled" } as const),
            OpenFailed: (failed) => err(failed),
          }),
      });
    },
  };
};
