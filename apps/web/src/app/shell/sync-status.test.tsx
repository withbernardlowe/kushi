import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";
import type { UnsyncedFile } from "@kushi/core/sync/index.ts";
import { createImportRun, ImportRunContext } from "../vault/import-progress.ts";
import type { RemoteView } from "../vault/remote-status.ts";
import { SyncStatus } from "./sync-status.tsx";

const unmounts: (() => void)[] = [];

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  document.body.replaceChildren();
});

const remote = (overrides: Partial<RemoteView>): RemoteView => ({
  online: true,
  pending: 0,
  syncing: false,
  lastSynced: undefined,
  server: "https://kushi.example.com",
  offlineAccess: "folder",
  setOfflineAccess: () => undefined,
  localFolder: "日常",
  ...overrides,
});

/**
 * Renders the sync status of the vault 日常 and opens its details, the
 * status named `status`; gives the files opened.
 */
const openDetails = async (view: RemoteView, status: RegExp = /沒同步|同步失敗/) => {
  const opened: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <ImportRunContext value={createImportRun()}>
        <SyncStatus vaultName="日常" remote={view} onOpenFile={(path) => opened.push(path)} />
      </ImportRunContext>,
    ),
  );
  unmounts.push(() => act(() => root.unmount()));
  await userEvent.click(page.getByRole("button", { name: status }));
  return { opened, details: page.getByRole("dialog", { name: "同步狀態" }) };
};

const textOf = (details: Locator): string => details.element().textContent;

const tooLarge = (path: string, size = 120_000_000): UnsyncedFile => ({
  path,
  reason: { _tag: "TooLarge", size, limit: 100_000_000 },
});
const failed = (path: string): UnsyncedFile => ({
  path,
  reason: { _tag: "ServerFailed", status: 500 },
});

describe("the details of a sync of 20 files or more", () => {
  test("a progress bar and how many files have gone", async () => {
    const { details } = await openDetails(
      remote({ syncing: true, transfer: { done: 5, total: 20 } }),
      /^同步中/,
    );

    expect(textOf(details)).toContain("「日常」同步中");
    expect(textOf(details)).toContain("已傳 5 / 20 個檔案");
    const bar = details.element().querySelector("progress");
    expect([bar?.value, bar?.max]).toEqual([5, 20]);
  });

  test("files failing too, the details say how far the others have gone", async () => {
    const { details } = await openDetails(
      remote({
        syncing: true,
        unsynced: [failed("掃描/合約.pdf")],
        transfer: { done: 5, total: 20 },
      }),
    );

    expect(textOf(details)).toContain("1 個檔案同步失敗");
    expect(textOf(details)).toContain("已傳 5 / 20 個檔案");
  });
});

describe("the details of files that did not sync", () => {
  test("too large: each file with its size and the limit, and that it stays in the folder", async () => {
    const { details } = await openDetails(
      remote({ unsynced: [tooLarge("附件/講座錄影.mp4"), tooLarge("長.md", 1_600_000)] }),
    );

    expect(textOf(details)).toContain("「日常」已同步，2 個檔案沒同步");
    expect(textOf(details)).toContain("附件/講座錄影.mp4120 MB，超過 100 MB 的上限");
    expect(textOf(details)).toContain("長.md1.6 MB，超過 100 MB 的上限");
    expect(textOf(details)).toContain(
      "這些檔案留在電腦上的「日常」目錄裡，不會送到伺服器，別的裝置看不到。",
    );
    await expect.element(details.getByRole("button", { name: "現在再試" })).not.toBeInTheDocument();
  });

  test("the server failed: when it is tried again, and a button to try now", async () => {
    let retried = 0;
    const { details } = await openDetails(
      remote({
        unsynced: [failed("掃描/合約.pdf")],
        retryAt: new Date(Date.now() + 120_000),
        retryNow: () => {
          retried += 1;
        },
      }),
    );

    expect(textOf(details)).toContain("1 個檔案同步失敗");
    expect(textOf(details)).toContain("掃描/合約.pdf伺服器出錯，2 分鐘後自動再試");
    expect(textOf(details)).toContain("其他檔案照常同步。");
    await userEvent.click(details.getByRole("button", { name: "現在再試" }));
    expect(retried).toBe(1);
  });

  test("lists five files at most, and how many more there are", async () => {
    const files = ["a", "b", "c", "d", "e", "f", "g"].map((name) => tooLarge(`${name}.mp4`));
    const { details } = await openDetails(remote({ unsynced: files }));

    await expect.element(details.getByRole("button", { name: "e.mp4" })).toBeVisible();
    await expect.element(details.getByRole("button", { name: "f.mp4" })).not.toBeInTheDocument();
    expect(textOf(details)).toContain("還有 2 個");
  });

  test("a file's name opens it", async () => {
    const { details, opened } = await openDetails(
      remote({ unsynced: [tooLarge("附件/講座錄影.mp4")] }),
    );

    await userEvent.click(details.getByRole("button", { name: "附件/講座錄影.mp4" }));

    expect(opened).toEqual(["附件/講座錄影.mp4"]);
    // The details close, out of the way of the file.
    expect(document.querySelector(".sync-details")?.matches(":popover-open")).toBe(false);
  });
});
