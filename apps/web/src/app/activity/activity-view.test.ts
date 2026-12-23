import { describe, expect, test } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import type { ActivityEvent, ResolvedHow } from "@kushi/core/sync/protocol.ts";
import { daysOf, latestSummary, type SentencePart } from "./activity-view.ts";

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

  test("counts what an import brought in, and what it left out", () => {
    expect(summary({ type: "imported", imported: 3, notImported: 0, failed: [] })).toBe(
      "最近：09:12 匯入 3 個檔案",
    );
    expect(
      summary({
        type: "imported",
        folder: notePath("舊筆記"),
        imported: 117,
        notImported: 2,
        failed: [],
      }),
    ).toBe("最近：09:12 匯入 117 個檔案，2 個沒匯入");
  });

  test("names the day when it was not today", () => {
    const write: ActivityEvent = { type: "write", path: notePath("a.md"), reason: "edit" };
    expect(summary(write, new Date(2026, 11, 9, 23, 10))).toBe("最近：昨天 23:10 改了 1 篇筆記");
    expect(summary(write, new Date(2026, 11, 2, 8, 5))).toBe(
      "最近：12 月 2 日 08:05 改了 1 篇筆記",
    );
  });
});

describe("the task store (任務庫)", () => {
  const TASKS = notePath(".kushi/tasks.json");
  const COPY = notePath(".kushi/tasks（Kushi 衝突 12-10 09.05）.json");
  const sentence = (event: ActivityEvent) =>
    daysOf(
      [{ id: "1", at: NOW.getTime(), actor: { kind: "device", name: "手機" }, event }],
      NOW,
      "筆記",
    )[0]?.entries[0]?.sentence;

  test("is called 任務, and opens the task page", () => {
    expect(sentence({ type: "write", path: TASKS, reason: "edit" })).toEqual([
      { _tag: "Text", text: "改了" },
      { _tag: "Tasks" },
    ]);
    expect(
      sentence({ type: "unsynced", path: TASKS, reason: { _tag: "ServerFailed", status: 503 } }),
    ).toEqual([{ _tag: "Tasks" }, { _tag: "Text", text: "同步失敗" }]);
  });

  test("its conflict copy, which Kushi cannot open, is no link", () => {
    expect(sentence({ type: "conflictCopy", path: COPY, from: TASKS })).toEqual([
      { _tag: "Tasks" },
      { _tag: "Text", text: "兩邊都改過，這台裝置的版本另存成 " },
      { _tag: "Text", text: COPY },
    ]);
  });
});

describe("a report (回報) of a file that did not sync", () => {
  /** The one entry `event` makes: its sentence as text, paths in 〈〉, its detail, whether a problem. */
  const shown = (event: ActivityEvent) => {
    const entry = {
      id: "1",
      at: new Date(2026, 11, 10, 9, 12).getTime(),
      actor: { kind: "device" as const, name: "Kushi CLI · macOS" },
      event,
    };
    const view = daysOf([entry], NOW, "筆記")[0]?.entries[0];
    const sentence = (view?.sentence ?? [])
      .map((part: SentencePart) =>
        part._tag === "File" ? `〈${part.path}〉` : part._tag === "Text" ? part.text : "任務",
      )
      .join("");
    return { sentence, detail: view?.detail, problem: view?.problem };
  };

  test("too large: says the file did not sync, how large it is, and where it stays; a problem", () => {
    expect(
      shown({
        type: "unsynced",
        path: notePath("附件/講座錄影.mp4"),
        reason: { _tag: "TooLarge", size: 300_000_000, limit: 100_000_000 },
        keptIn: "筆記",
      }),
    ).toEqual({
      sentence: "〈附件/講座錄影.mp4〉 沒同步",
      detail: "300 MB，超過 100 MB 的上限。留在電腦上的「筆記」目錄裡。",
      problem: true,
    });
  });

  test("the server failed: says the sync failed, and that it is tried again; a problem", () => {
    expect(
      shown({
        type: "unsynced",
        path: notePath("a.md"),
        reason: { _tag: "ServerFailed", status: 503 },
      }),
    ).toEqual({
      sentence: "〈a.md〉 同步失敗",
      detail: "伺服器出錯（503），之後會自動再試。",
      problem: true,
    });
  });

  test("deleted offline but changed elsewhere: says the file was not deleted, and why; a problem", () => {
    const event = {
      type: "unsynced",
      path: notePath("a.md"),
      reason: { _tag: "ChangedElsewhere" },
    } as const;

    expect(shown(event)).toEqual({
      sentence: "〈a.md〉 沒有刪除",
      detail: "離線時刪除了它，但別的裝置在那之後改過，所以留著。",
      problem: true,
    });
    expect(summary(event)).toBe("最近：09:12 1 篇筆記沒有刪除");
  });

  test("resolved: says how, and is no problem", () => {
    const resolved = (how: ResolvedHow) =>
      shown({ type: "resolved", path: notePath("附件/講座錄影.mp4"), how });

    expect([
      resolved("synced"),
      resolved("excluded"),
      resolved("deleted"),
      resolved("reasonChanged"),
    ]).toEqual([
      { sentence: "〈附件/講座錄影.mp4〉 已同步", detail: undefined, problem: false },
      {
        sentence: "〈附件/講座錄影.mp4〉 不再同步",
        detail: "排除規則（.kushi/ignore）排除了它。",
        problem: false,
      },
      { sentence: "附件/講座錄影.mp4 刪掉了，不必再同步", detail: undefined, problem: false },
      {
        sentence: "〈附件/講座錄影.mp4〉 沒同步的原因變了",
        detail: "新的原因在較新的那一筆。",
        problem: false,
      },
    ]);
  });

  test("is summed up for the sync status", () => {
    expect(
      summary({
        type: "unsynced",
        path: notePath("a.mp4"),
        reason: { _tag: "TooLarge", size: 300, limit: 100 },
      }),
    ).toBe("最近：09:12 1 個檔案沒同步");
    expect(summary({ type: "resolved", path: notePath("a.mp4"), how: "synced" })).toBe(
      "最近：09:12 1 個檔案已同步",
    );
    expect(summary({ type: "resolved", path: notePath("a.mp4"), how: "reasonChanged" })).toBe(
      "最近：09:12 1 個檔案沒同步的原因變了",
    );
  });
});
