import {
  type AsyncResult,
  err,
  fromPromise,
  match,
  ok,
  unreachable,
} from "@kushi/core/lib/result/index.ts";
import { fileSystemVault } from "./file-system-vault.ts";
import type { HandleMemory } from "./handle-memory.ts";
import {
  type OpenOutcome,
  OpenFailed,
  type ResumeOutcome,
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

/**
 * Local mode (本機模式): a folder on this computer, picked through File
 * System Access, and remembered in `memory` so the next visit comes back
 * to it. Whether it is possible is decided by the feature, never by the
 * browser's name, so a Chromium with it switched off (Brave) is
 * unsupported too.
 */
export const localVaultSource = (picker: DirectoryPicker, memory: HandleMemory): VaultSource => {
  /** The folder `start` found waiting for permission, for `resume`. */
  let waiting: FileSystemDirectoryHandle | undefined;

  return {
    start: async (): Promise<VaultStart> => {
      if (picker.showDirectoryPicker === undefined) return { _tag: "Unsupported" };
      const recalled = await memory.recall();
      // Storage that will not answer is as if nothing was remembered.
      const handle = recalled._tag === "Ok" ? recalled.value : undefined;
      if (handle === undefined) return { _tag: "NoVault" };
      const access = await permission(() => handle.queryPermission?.(READ_WRITE));
      switch (access) {
        case "granted":
          return (await isThere(handle))
            ? { _tag: "Ready", vault: fileSystemVault(handle) }
            : { _tag: "NoVault" };
        case "prompt":
          waiting = handle;
          return { _tag: "NeedsPermission", name: handle.name };
        case "denied":
          return { _tag: "NoVault" };
        default:
          return unreachable(access);
      }
    },
    resume: async (): Promise<ResumeOutcome> => {
      const handle = waiting;
      if (handle === undefined) return { _tag: "Gone" };
      // Chrome asks only inside a user gesture; without one it throws.
      const asked = await permission(() => handle.requestPermission?.(READ_WRITE));
      if (asked !== "granted") return { _tag: "Denied" };
      if (!(await isThere(handle))) return { _tag: "Gone" };
      waiting = undefined;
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
          // Not remembering only costs picking it again next time: the folder still opens.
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
