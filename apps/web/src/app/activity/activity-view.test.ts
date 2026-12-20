import { describe, expect, test } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import type { ActivityEvent } from "@kushi/core/sync/protocol.ts";
import { latestSummary } from "./activity-view.ts";

const NOW = new Date(2026, 11, 10, 9, 30);

const summary = (event: ActivityEvent, at = new Date(2026, 11, 10, 9, 12)) =>
  latestSummary({ id: "1", at: at.getTime(), actor: { kind: "device", name: "手機" }, event }, NOW);

describe("the latest entry, summed up for the sync status", () => {
  test("says when and what, counting what it was done to in place of its path", () => {
    expect(summary({ type: "write", path: notePath("日記/今天.md"), reason: "edit" })).toBe(
      "最近：09:12 改了 1 篇筆記",
    );
    expect(summary({ type: "create", kind: "file", path: notePath("影片/demo.mov") })).toBe(
      "最近：09:12 建立 1 個檔案",
    );
    expect(summary({ type: "delete", kind: "folder", path: notePath("草稿") })).toBe(
      "最近：09:12 刪除 1 個目錄",
    );
    expect(summary({ type: "moveFile", from: notePath("a.md"), to: notePath("封存/a.md") })).toBe(
      "最近：09:12 搬了 1 篇筆記",
    );
    expect(
      summary({
        type: "conflictCopy",
        path: notePath("a（Kushi 衝突）.md"),
        from: notePath("a.md"),
      }),
    ).toBe("最近：09:12 另存 1 份衝突副本");
  });

  test("names the day when it was not today", () => {
    const write: ActivityEvent = { type: "write", path: notePath("a.md"), reason: "edit" };
    expect(summary(write, new Date(2026, 11, 9, 23, 10))).toBe("最近：昨天 23:10 改了 1 篇筆記");
    expect(summary(write, new Date(2026, 11, 2, 8, 5))).toBe(
      "最近：12 月 2 日 08:05 改了 1 篇筆記",
    );
  });
});
