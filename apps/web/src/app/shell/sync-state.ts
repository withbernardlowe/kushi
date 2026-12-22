import { unreachable } from "@kushi/core/lib/result/index.ts";
import { tooLargeLabel, type UnsyncedFile, type UnsyncedReason } from "@kushi/core/sync/index.ts";
import type { Progress } from "../../adapters/remote-vault.ts";
import type { RemoteView } from "../vault/remote-status.ts";

/**
 * Where a remote vault's sync stands, as the top bar's sync status shows it
 * (SyncStatus in docs/design-system.md).
 */
export type SyncState =
  | { readonly _tag: "Synced" }
  /** Sending or receiving; with `transfer`, 20 files or more, how far they have gone (同步中 n%). */
  | { readonly _tag: "Syncing"; readonly transfer?: Progress }
  /**
   * The first download into a folder on this computer (the Local Copy), `done`
   * of `total` files; with `up`, the first upload of a folder's files into an
   * empty vault (上傳中).
   */
  | {
      readonly _tag: "Downloading";
      readonly done: number;
      readonly total: number;
      readonly up?: boolean;
    }
  | ({ readonly _tag: "Importing" } & ImportProgress)
  | { readonly _tag: "Offline"; readonly pending: number }
  /** The folder on this computer the vault syncs to waits for the browser's permission again. */
  | { readonly _tag: "NeedsPermission" }
  /**
   * Synced, but for `files`, too large for the server (已同步 · n 個檔案沒同步);
   * syncing again, how far 20 files or more have gone, for the details.
   */
  | {
      readonly _tag: "Unsynced";
      readonly files: readonly UnsyncedFile[];
      readonly transfer?: Progress;
    }
  /**
   * The server failed on `failed` of `files` (n 個檔案同步失敗), tried again
   * at `retryAt`; the rest of `files` are too large.
   */
  | {
      readonly _tag: "SyncFailed";
      readonly failed: number;
      readonly files: readonly UnsyncedFile[];
      readonly retryAt?: Date;
      /** Trying again, how far 20 files or more have gone, for the details. */
      readonly transfer?: Progress;
    };

/** How far an import into the vault has come (匯入中). */
export type ImportProgress = {
  /** What was dropped, as the details name it: `「aaa」`, or `「aaa」等 3 項`. */
  readonly source: string;
  /** How many files are written or given up on, of `total`. */
  readonly done: number;
  readonly total: number;
};

/** How far `progress` has come, in whole percent, 100 only once every file is done. */
export const percentOf = (progress: { readonly done: number; readonly total: number }): number =>
  progress.total === 0 ? 0 : Math.floor((progress.done / progress.total) * 100);

/** How many files one sync has to sync before the top bar says how far it has gone. */
const SHOWN_FROM = 20;

/** How a state shows: quiet ones fade with the top bar, `warn` ones stay while immersed. */
export type SyncTone = "quiet" | "warn";

/** The files the server failed on, first, then the ones too large; each by path. */
const failedFirst = (files: readonly UnsyncedFile[]): UnsyncedFile[] => [
  ...files.filter((file) => file.reason._tag === "ServerFailed"),
  ...files.filter((file) => file.reason._tag !== "ServerFailed"),
];

/**
 * The state `remote` is in, `importing` into it or not: a folder waiting for
 * permission wins over everything else, then offline. Files that did not
 * sync stay shown while it syncs again.
 */
export const syncStateOf = (remote: RemoteView, importing?: ImportProgress): SyncState => {
  if (remote.needsPermission === true) return { _tag: "NeedsPermission" };
  if (!remote.online) return { _tag: "Offline", pending: remote.pending };
  if (remote.download !== undefined) return { _tag: "Downloading", ...remote.download };
  if (importing !== undefined) return { _tag: "Importing", ...importing };
  const shownTransfer =
    remote.transfer !== undefined && remote.transfer.total >= SHOWN_FROM
      ? { transfer: remote.transfer }
      : {};
  const unsynced = remote.unsynced ?? [];
  const failed = unsynced.filter((file) => file.reason._tag === "ServerFailed").length;
  if (failed > 0) {
    return {
      _tag: "SyncFailed",
      failed,
      files: failedFirst(unsynced),
      ...(remote.retryAt === undefined ? {} : { retryAt: remote.retryAt }),
      ...shownTransfer,
    };
  }
  if (unsynced.length > 0) return { _tag: "Unsynced", files: unsynced, ...shownTransfer };
  if (remote.syncing || remote.pending > 0) return { _tag: "Syncing", ...shownTransfer };
  return { _tag: "Synced" };
};

/** The words on the top bar. */
export const syncLabel = (state: SyncState): string => {
  switch (state._tag) {
    case "Synced":
      return "已同步";
    case "Syncing":
      return state.transfer === undefined ? "同步中" : `同步中 ${percentOf(state.transfer)}%`;
    case "Downloading":
      return `${state.up === true ? "上傳中" : "下載中"} ${percentOf(state)}%`;
    case "Importing":
      return `匯入中 ${percentOf(state)}%`;
    case "Offline":
      return state.pending === 0 ? "離線" : `離線 · ${state.pending} 筆待送`;
    case "NeedsPermission":
      return "同步暫停：需要許可";
    case "Unsynced":
      return `已同步 · ${state.files.length} 個檔案沒同步`;
    case "SyncFailed":
      return `${state.failed} 個檔案同步失敗`;
    default:
      return unreachable(state);
  }
};

export const syncTone = (state: SyncState): SyncTone => {
  switch (state._tag) {
    case "Synced":
    case "Syncing":
    case "Downloading":
    case "Importing":
      return "quiet";
    case "Offline":
    case "NeedsPermission":
    case "Unsynced":
    case "SyncFailed":
      return "warn";
    default:
      return unreachable(state);
  }
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `then` was, at `now`: 剛剛, 〈n〉 分鐘前, 〈n〉 小時前, 〈n〉 天前. */
export const agoLabel = (then: Date, now: Date): string => {
  const elapsed = now.getTime() - then.getTime();
  if (elapsed < MINUTE) return "剛剛";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} 分鐘前`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} 小時前`;
  return `${Math.floor(elapsed / DAY)} 天前`;
};

/** How long until `at`, from `now`, as the reason says it: 〈n〉 秒後, 〈n〉 分鐘後. */
const untilLabel = (at: Date, now: Date): string => {
  const seconds = Math.max(0, Math.ceil((at.getTime() - now.getTime()) / 1000));
  return seconds < 60 ? `${seconds} 秒後` : `${Math.ceil(seconds / 60)} 分鐘後`;
};

/**
 * Why a file did not sync, as its row in the details says it; with `retry`,
 * when it is tried again (`at`) counted from `now`, else 稍後.
 */
export const reasonLabel = (
  reason: UnsyncedReason,
  retry?: { readonly at: Date | undefined; readonly now: Date },
): string => {
  switch (reason._tag) {
    case "TooLarge":
      return tooLargeLabel(reason.size, reason.limit);
    case "ServerFailed":
      return retry?.at === undefined
        ? "伺服器出錯，稍後自動再試"
        : `伺服器出錯，${untilLabel(retry.at, retry.now)}自動再試`;
    case "ChangedElsewhere":
      return "別的裝置改過，沒有刪除";
    default:
      return unreachable(reason);
  }
};

/** The server as the details show it: its host, without the scheme. */
export const serverLabel = (origin: string): string => URL.parse(origin)?.host ?? origin;
