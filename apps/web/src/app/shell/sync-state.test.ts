import { describe, expect, test } from "vitest";
import type { UnsyncedFile } from "@kushi/core/sync/index.ts";
import type { RemoteView } from "../vault/remote-status.ts";
import { agoLabel, type ImportProgress, syncLabel, syncStateOf, syncTone } from "./sync-state.ts";

const remote = (overrides: Partial<RemoteView>): RemoteView => ({
  online: true,
  pending: 0,
  syncing: false,
  lastSynced: undefined,
  server: undefined,
  offlineAccess: "opened",
  setOfflineAccess: () => undefined,
  ...overrides,
});

const shown = (view: RemoteView, importing?: ImportProgress) => {
  const state = syncStateOf(view, importing);
  return [syncLabel(state), syncTone(state)];
};

describe("the sync status", () => {
  test("is 已同步 and quiet with nothing to send", () => {
    expect(shown(remote({}))).toEqual(["已同步", "quiet"]);
  });

  test("is 同步中 while sending or receiving, or with changes about to go", () => {
    expect(shown(remote({ syncing: true }))).toEqual(["同步中", "quiet"]);
    expect(shown(remote({ pending: 2 }))).toEqual(["同步中", "quiet"]);
  });

  test("with 20 files or more to sync, says how far they have gone; with fewer, only 同步中", () => {
    expect(shown(remote({ syncing: true, transfer: { done: 5, total: 20 } }))).toEqual([
      "同步中 25%",
      "quiet",
    ]);
    expect(shown(remote({ syncing: true, transfer: { done: 19, total: 20 } }))).toEqual([
      "同步中 95%",
      "quiet",
    ]);
    expect(shown(remote({ syncing: true, transfer: { done: 5, total: 19 } }))).toEqual([
      "同步中",
      "quiet",
    ]);
  });

  test("offline, is a warning that counts what waits", () => {
    expect(shown(remote({ online: false }))).toEqual(["離線", "warn"]);
    expect(shown(remote({ online: false, pending: 3, syncing: true }))).toEqual([
      "離線 · 3 筆待送",
      "warn",
    ]);
  });

  test("while a folder's files first go up into an empty vault, is 上傳中 with how far it is", () => {
    expect(shown(remote({ syncing: true, download: { done: 1, total: 4, up: true } }))).toEqual([
      "上傳中 25%",
      "quiet",
    ]);
  });

  test("while the first download into a folder on the computer goes on, is 下載中 with how far it is", () => {
    expect(shown(remote({ syncing: true, download: { done: 2, total: 5 } }))).toEqual([
      "下載中 40%",
      "quiet",
    ]);
    expect(shown(remote({ syncing: true, download: { done: 0, total: 0 } }))).toEqual([
      "下載中 0%",
      "quiet",
    ]);
    expect(shown(remote({ online: false, pending: 1, download: { done: 2, total: 5 } }))).toEqual([
      "離線 · 1 筆待送",
      "warn",
    ]);
  });

  test("while importing, is 匯入中 with how far it has come, over syncing but not over offline", () => {
    const importing = { source: "「筆記」", done: 1206, total: 4826 };
    expect(shown(remote({ syncing: true }), importing)).toEqual(["匯入中 24%", "quiet"]);
    expect(shown(remote({}), { ...importing, done: 0, total: 0 })).toEqual(["匯入中 0%", "quiet"]);
    expect(shown(remote({ online: false }), importing)).toEqual(["離線", "warn"]);
  });

  test("with the folder on the computer waiting for permission, is a warning over everything else", () => {
    expect(shown(remote({ needsPermission: true }))).toEqual(["同步暫停：需要許可", "warn"]);
    expect(shown(remote({ needsPermission: true, online: false, pending: 2 }))).toEqual([
      "同步暫停：需要許可",
      "warn",
    ]);
  });
});

describe("the sync status with files that did not sync", () => {
  const tooLarge: UnsyncedFile = {
    path: "附件/講座錄影.mp4",
    reason: { _tag: "TooLarge", size: 120_000_000, limit: 100_000_000 },
  };
  const failed: UnsyncedFile = {
    path: "掃描/合約.pdf",
    reason: { _tag: "ServerFailed", status: 500 },
  };

  test("too large for the server, is 已同步 with how many did not sync, a warning", () => {
    expect(shown(remote({ unsynced: [tooLarge] }))).toEqual(["已同步 · 1 個檔案沒同步", "warn"]);
  });

  test("the server failed on some, is how many failed, a warning over the files too large", () => {
    expect(shown(remote({ unsynced: [failed] }))).toEqual(["1 個檔案同步失敗", "warn"]);
    expect(shown(remote({ unsynced: [tooLarge, failed] }))).toEqual(["1 個檔案同步失敗", "warn"]);
  });

  test("stays while syncing again, but not over offline or a folder waiting for permission", () => {
    expect(shown(remote({ unsynced: [tooLarge], syncing: true, pending: 1 }))).toEqual([
      "已同步 · 1 個檔案沒同步",
      "warn",
    ]);
    expect(shown(remote({ unsynced: [failed], online: false }))).toEqual(["離線", "warn"]);
    expect(shown(remote({ unsynced: [failed], needsPermission: true }))).toEqual([
      "同步暫停：需要許可",
      "warn",
    ]);
  });

  test("stays over how far 20 files or more have gone, which the details still have", () => {
    const transfer = { done: 5, total: 20 };
    const view = remote({ unsynced: [failed], syncing: true, transfer });
    expect(shown(view)).toEqual(["1 個檔案同步失敗", "warn"]);
    expect(syncStateOf(view)).toMatchObject({ _tag: "SyncFailed", transfer });
    expect(syncStateOf(remote({ unsynced: [tooLarge], syncing: true, transfer }))).toMatchObject({
      _tag: "Unsynced",
      transfer,
    });
  });

  test("with none left, is 已同步 again", () => {
    expect(shown(remote({ unsynced: [] }))).toEqual(["已同步", "quiet"]);
  });
});

test("the last sync reads as how long ago it was", () => {
  const now = new Date(2026, 11, 17, 12, 0, 0);
  const before = (ms: number) => agoLabel(new Date(now.getTime() - ms), now);
  expect(before(59_000)).toBe("剛剛");
  expect(before(3 * 60_000)).toBe("3 分鐘前");
  expect(before(2 * 3_600_000 + 5 * 60_000)).toBe("2 小時前");
  expect(before(3 * 86_400_000)).toBe("3 天前");
});
