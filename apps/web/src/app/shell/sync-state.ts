import { unreachable } from "@kushi/core/lib/result/index.ts";
import type { RemoteView } from "../vault/remote-status.ts";

/**
 * Where a remote vault's sync stands, as the top bar's sync status shows it
 * (SyncStatus in docs/design-system.md).
 */
export type SyncState =
  | { readonly _tag: "Synced" }
  | { readonly _tag: "Syncing" }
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
  | { readonly _tag: "NeedsPermission" };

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

/** How a state shows: quiet ones fade with the top bar, `warn` ones stay while immersed. */
export type SyncTone = "quiet" | "warn";

/**
 * The state `remote` is in, `importing` into it or not: a folder waiting for
 * permission wins over everything else, then offline.
 */
export const syncStateOf = (remote: RemoteView, importing?: ImportProgress): SyncState => {
  if (remote.needsPermission === true) return { _tag: "NeedsPermission" };
  if (!remote.online) return { _tag: "Offline", pending: remote.pending };
  if (remote.download !== undefined) return { _tag: "Downloading", ...remote.download };
  if (importing !== undefined) return { _tag: "Importing", ...importing };
  if (remote.syncing || remote.pending > 0) return { _tag: "Syncing" };
  return { _tag: "Synced" };
};

/** The words on the top bar. */
export const syncLabel = (state: SyncState): string => {
  switch (state._tag) {
    case "Synced":
      return "已同步";
    case "Syncing":
      return "同步中";
    case "Downloading":
      return `${state.up === true ? "上傳中" : "下載中"} ${percentOf(state)}%`;
    case "Importing":
      return `匯入中 ${percentOf(state)}%`;
    case "Offline":
      return state.pending === 0 ? "離線" : `離線 · ${state.pending} 筆待送`;
    case "NeedsPermission":
      return "同步暫停：需要許可";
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

/** The server as the details show it: its host, without the scheme. */
export const serverLabel = (origin: string): string => URL.parse(origin)?.host ?? origin;
