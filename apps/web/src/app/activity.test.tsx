// The activity log (活動紀錄) screen, on a vault of a memory server opened
// as the app opens one on a Kushi server, and its entry in the vault menu.
import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { createSampleVault } from "@kushi/core/core/vault/sample-vault.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  createMemoryServerVault,
  type MemoryServerVault,
  ServerUnreachable,
  type ServerVault,
} from "@kushi/core/sync/index.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { kushiServerAdapter, kushiServerVault } from "../adapters/kushi-server-vault.ts";
import { addressOf, renderApp, unmountApps, vaultMenuButton } from "./testing.tsx";

afterEach(() => {
  unmountApps();
});

/** Where the manual clock starts: 2026-12-10 09:05 here. */
const TODAY = new Date(2026, 11, 10, 9, 5);
const at = (day: number, hours: number, minutes: number) =>
  new Date(2026, 11, day, hours, minutes).getTime();

/** The conflict copy the CLI made of today's diary. */
const COPY = "日記/2026-12-10（Kushi 衝突 12-10 09.05）.md";

/**
 * A vault on a memory server whose clock `setNow` sets, with a few
 * changes logged over three days by two devices and an integration key.
 */
const vaultWithActivity = async () => {
  let now = TODAY.getTime();
  const server: MemoryServerVault = createMemoryServerVault(
    {
      files: {
        "草稿/想法.md": "想法",
        "草稿/點子.md": "",
        "讀書會.md": "[[點子]]",
        "日記/2026-12-09.md": "[[點子]]",
        "日記/2026-12-10.md": "",
      },
    },
    { device: "Kushi · macOS 上的 Chrome", now: () => now },
  );
  const must = <T,>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
    result._tag === "Ok" ? result.value : panic("expected Ok", result.error);
  const versionOf = async (raw: string) => must(await server.read(notePath(raw))).version;

  now = at(8, 21, 3);
  must(
    await server.asIntegrationKey("早晨排程").create(notePath("專案/活動紀錄.md"), encodeUtf8("")),
  );
  now = at(9, 10, 48);
  const cli = server.asDevice("Kushi CLI · macOS");
  must(await cli.deleteFile(notePath("草稿/想法.md"), await versionOf("草稿/想法.md")));
  now = at(9, 16, 20);
  must(await cli.move(notePath("草稿/點子.md"), notePath("草稿/靈感.md"), { links: "rewrite" }));
  for (const [minutes, text] of [
    [40, "今天"],
    [48, "今天下雨"],
    [57, "今天下雨，"],
    [64, "今天下雨，在家"],
  ] as const) {
    now = at(10, 8, minutes);
    must(
      await server.write(
        notePath("日記/2026-12-10.md"),
        encodeUtf8(text),
        await versionOf("日記/2026-12-10.md"),
      ),
    );
  }
  now = at(10, 9, 5);
  must(
    await cli.create(notePath(COPY), encodeUtf8("在 CLI 寫的"), {
      conflictOf: notePath("日記/2026-12-10.md"),
    }),
  );
  return kushiServerVault("日記本", server);
};

const openActivity = async (path = "/activity") =>
  renderApp(path, fakeVaultSource({ start: { _tag: "Ready", vault: await vaultWithActivity() } }), {
    clock: createManualClock(TODAY),
  });

/** Each day's heading, then each entry's lines, as the screen reads them. */
const screenText = () =>
  [...document.querySelectorAll(".activity-day")].map((day) => ({
    day: day.querySelector("h2")?.textContent,
    entries: [...day.querySelectorAll(".activity-entry")].map((entry) =>
      [...entry.querySelectorAll(".activity-time, .activity-line > *")].map(
        (line) => line.textContent,
      ),
    ),
  }));

test("a change to the tasks says 任務, which opens the task page", async () => {
  const server = createMemoryServerVault({ files: {} }, { now: () => TODAY.getTime() });
  await server.create(notePath(".kushi/tasks.json"), encodeUtf8('{"version":1,"tasks":[]}'));
  const vault = kushiServerVault("日記本", server);
  const { router } = await renderApp(
    "/activity",
    fakeVaultSource({ start: { _tag: "Ready", vault } }),
    { clock: createManualClock(TODAY) },
  );
  const line = page.getByText("建立任務");
  await expect.element(line).toBeVisible();
  await userEvent.click(line.getByRole("link", { name: "任務" }));
  await expect.element(page.getByRole("heading", { name: "任務" })).toBeVisible();
  expect(addressOf(router)).toBe("/tasks");
});

describe("the activity log", () => {
  test("shows each change grouped by day, newest first: when, what, and the device that made it", async () => {
    await openActivity();

    await expect.element(page.getByRole("heading", { name: "活動紀錄", level: 1 })).toBeVisible();
    await expect
      .element(page.getByText("「日記本」最近 90 天發生的事，每台裝置看到的都一樣。"))
      .toBeVisible();
    await expect.poll(screenText).toEqual([
      {
        day: "今天 · 12 月 10 日",
        entries: [
          [
            "09:05",
            `日記/2026-12-10.md 兩邊都改過，這台裝置的版本另存成 ${COPY}`,
            "Kushi CLI · macOS",
          ],
          ["09:04", "改了 日記/2026-12-10.md", "08:40–09:04", "Kushi · macOS 上的 Chrome"],
        ],
      },
      {
        day: "昨天 · 12 月 9 日",
        entries: [
          [
            "16:20",
            "把 草稿/點子.md 改名成 草稿/靈感.md，並更新了 2 篇筆記裡的連結",
            "日記/2026-12-09.md讀書會.md",
            "Kushi CLI · macOS",
          ],
          ["10:48", "刪除 草稿/想法.md", "在垃圾桶裡，30 天內可以還原。", "Kushi CLI · macOS"],
        ],
      },
      {
        day: "12 月 8 日",
        entries: [["21:03", "建立 專案/活動紀錄.md", "整合金鑰「早晨排程」"]],
      },
    ]);
  });

  test("ends with the note that what is older than 90 days is gone", async () => {
    await openActivity();

    await expect.element(page.getByText("更早的紀錄超過 90 天，已經清掉。")).toBeVisible();
    expect(document.querySelector(".activity-log")?.lastElementChild?.textContent).toBe(
      "更早的紀錄超過 90 天，已經清掉。",
    );
  });

  test("with nothing to show, says so, without the note on what is older", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "" } });
    await renderApp(
      "/activity",
      fakeVaultSource({ start: { _tag: "Ready", vault: kushiServerVault("日記本", server) } }),
    );

    await expect.element(page.getByText("還沒有任何紀錄。")).toBeVisible();
    expect(page.getByText("更早的紀錄超過 90 天，已經清掉。").query()).toBeNull();

    await userEvent.click(page.getByRole("button", { name: /只看問題/ }));

    await expect.element(page.getByText("沒有問題。")).toBeVisible();
    expect(page.getByText("更早的紀錄超過 90 天，已經清掉。").query()).toBeNull();
  });

  test("lists the notes a rename rewrote the links of under it, each opening its note", async () => {
    const { router } = await openActivity();
    const rename = page.getByRole("listitem").filter({ hasText: "改名成 草稿/靈感.md" });
    const rewritten = rename.getByRole("list", { name: "更新了連結的筆記" });

    await expect.element(rewritten).toBeVisible();
    expect(
      rewritten
        .getByRole("listitem")
        .elements()
        .map((each) => each.textContent),
    ).toEqual(["日記/2026-12-09.md", "讀書會.md"]);
    await userEvent.click(rewritten.getByRole("link", { name: "讀書會.md" }));

    await expect.poll(() => addressOf(router)).toBe("/n/讀書會.md");
  });

  test("a path opens its file", async () => {
    const { router } = await openActivity();

    const edited = page.getByRole("listitem").filter({ hasText: "改了 日記/2026-12-10.md" });
    await userEvent.click(edited.getByRole("link", { name: "日記/2026-12-10.md" }));

    await expect.poll(() => addressOf(router)).toBe("/n/日記/2026-12-10.md");
  });

  test("a path opens its file from the keyboard", async () => {
    const { router } = await openActivity();
    const link = page.getByRole("link", { name: "專案/活動紀錄.md" });
    await expect.element(link).toBeVisible();

    link.element().focus();
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => addressOf(router)).toBe("/n/專案/活動紀錄.md");
  });

  test("a conflict copy is marked as a problem, the note and its copy each a link", async () => {
    const { router } = await openActivity();
    const copied = page.getByRole("listitem").filter({ hasText: "兩邊都改過" });

    await expect.element(copied.getByRole("img", { name: "問題" })).toBeVisible();
    expect(page.getByRole("img", { name: "問題" }).all()).toHaveLength(1);
    await expect.element(copied.getByRole("link", { name: "日記/2026-12-10.md" })).toBeVisible();
    await userEvent.click(copied.getByRole("link", { name: COPY }));

    await expect.poll(() => addressOf(router)).toBe(`/n/${COPY}`);
  });

  test("a file a device reported as not synced is a problem, and its resolution is not", async () => {
    const server = createMemoryServerVault({ files: {} }, { now: () => TODAY.getTime() });
    const path = notePath("附件/講座錄影.mp4");
    const reported = await server.asDevice("Kushi CLI · macOS").report([
      {
        id: "r1",
        at: at(10, 8, 30),
        event: {
          type: "unsynced",
          path,
          reason: { _tag: "TooLarge", size: 300_000_000, limit: 100_000_000 },
          keptIn: "筆記",
        },
      },
      { id: "r2", at: at(10, 9, 2), event: { type: "resolved", path, how: "synced" } },
    ]);
    expect(reported._tag).toBe("Ok");
    const vault = kushiServerVault("日記本", server);
    await renderApp("/activity", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
      clock: createManualClock(TODAY),
    });

    await expect.poll(screenText).toEqual([
      {
        day: "今天 · 12 月 10 日",
        entries: [
          ["09:02", "附件/講座錄影.mp4 已同步", "Kushi CLI · macOS"],
          [
            "08:30",
            "附件/講座錄影.mp4 沒同步",
            "300 MB，超過 100 MB 的上限。留在電腦上的「筆記」目錄裡。",
            "Kushi CLI · macOS",
          ],
        ],
      },
    ]);
    const unsynced = page.getByRole("listitem").filter({ hasText: "沒同步" });
    await expect.element(unsynced.getByRole("img", { name: "問題" })).toBeVisible();
    expect(page.getByRole("img", { name: "問題" }).all()).toHaveLength(1);
    await expect.element(page.getByRole("button", { name: "只看問題 · 1" })).toBeVisible();
  });

  test("an import's result lists the files left out under it, with why, and is a problem only when some were", async () => {
    const server = createMemoryServerVault({ files: {} }, { now: () => TODAY.getTime() });
    const reported = await server.report([
      {
        id: "r1",
        at: at(10, 8, 30),
        event: {
          type: "imported",
          folder: notePath("舊筆記"),
          imported: 117,
          notImported: 2,
          failed: [
            {
              path: notePath("舊筆記/錄音/0412.m4a"),
              reason: { _tag: "TooLarge", size: 140_000_000, limit: 100_000_000 },
            },
            { path: notePath("舊筆記/掃描.pdf"), reason: { _tag: "Unreadable" } },
          ],
        },
      },
      {
        id: "r2",
        at: at(10, 9, 2),
        event: { type: "imported", imported: 3, notImported: 0, failed: [] },
      },
    ]);
    expect(reported._tag).toBe("Ok");
    const vault = kushiServerVault("日記本", server);
    await renderApp("/activity", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
      clock: createManualClock(TODAY),
    });

    const failed = page.getByRole("list", { name: "沒匯入的檔案" });
    await expect.element(failed).toBeVisible();
    expect(
      failed
        .getByRole("listitem")
        .elements()
        .map((each) => each.textContent),
    ).toEqual([
      "舊筆記/錄音/0412.m4a：140 MB，超過 100 MB 的上限",
      "舊筆記/掃描.pdf：讀不到這個檔案",
    ]);
    expect(screenText()[0]?.entries.map((entry) => entry.slice(0, 2))).toEqual([
      ["09:02", "匯入「日記本」：3 個檔案"],
      ["08:30", "匯入「舊筆記」：117 個檔案，2 個沒匯入"],
    ]);
    const withFailures = page.getByRole("listitem").filter({ hasText: "2 個沒匯入" });
    await expect.element(withFailures.getByRole("img", { name: "問題" })).toBeVisible();
    expect(page.getByRole("img", { name: "問題" }).all()).toHaveLength(1);

    await userEvent.click(page.getByRole("button", { name: "只看問題 · 1" }));

    await expect
      .poll(() => screenText().flatMap((day) => day.entries.map((entry) => entry[1])))
      .toEqual(["匯入「舊筆記」：117 個檔案，2 個沒匯入"]);
  });

  test("a change this browser could not send, too large, is shown as a problem", async () => {
    const memory = createMemoryServerVault(
      { files: { "a.md": "一" } },
      {
        device: "Kushi · Linux 上的 Chrome",
        now: () => TODAY.getTime(),
        limits: { attachment: 1_000, note: 30, unhashedUpload: 1_000 },
      },
    );
    let reachable = true;
    const offline = async () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: async () => (reachable ? memory.list() : offline()),
      write: async (...args) => (reachable ? memory.write(...args) : offline()),
    };
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("日記本", server, { events, now: () => TODAY });
    await vault.listTree();
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");
    reachable = false;
    await vault.writeNote(notePath("a.md"), "一".repeat(11), read.value.version);
    reachable = true;
    events.dispatchEvent(new Event("online"));
    await expect
      .poll(async () => {
        const problems = await memory.activity({ problems: true });
        return problems._tag === "Ok" ? problems.value.problems : problems;
      })
      .toBe(1);
    await renderApp("/activity", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
      clock: createManualClock(TODAY),
    });

    await expect.poll(screenText).toEqual([
      {
        day: "今天 · 12 月 10 日",
        entries: [
          ["09:05", "a.md 沒同步", "33 B，超過 30 B 的上限。", "Kushi · Linux 上的 Chrome"],
        ],
      },
    ]);
    await expect.element(page.getByRole("button", { name: "只看問題 · 1" })).toBeVisible();
    return undefined;
  });

  test("只看問題 shows how many problems there are, and only them; 全部 shows everything again", async () => {
    await openActivity();
    // The filter chips in the sidebar have a 全部 too.
    const all = page.getByRole("group", { name: "顯示" }).getByRole("button", { name: "全部" });
    const problems = page.getByRole("button", { name: "只看問題 · 1" });
    await expect.element(problems).toHaveAttribute("aria-pressed", "false");
    await expect.element(all).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(problems);

    await expect.element(problems).toHaveAttribute("aria-pressed", "true");
    await expect.poll(screenText).toEqual([
      {
        day: "今天 · 12 月 10 日",
        entries: [
          [
            "09:05",
            `日記/2026-12-10.md 兩邊都改過，這台裝置的版本另存成 ${COPY}`,
            "Kushi CLI · macOS",
          ],
        ],
      },
    ]);

    await userEvent.click(all);

    await expect.poll(() => screenText().flatMap((day) => day.entries)).toHaveLength(5);
  });

  test("只看問題 is reached from the keyboard", async () => {
    await openActivity();
    const problems = page.getByRole("button", { name: /只看問題/ });
    await expect.element(problems).toBeVisible();

    problems.element().focus();
    await userEvent.keyboard("{Enter}");

    await expect.element(problems).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => screenText().flatMap((day) => day.entries)).toHaveLength(1);
  });

  test("the top bar names the screen", async () => {
    await openActivity();
    await expect.poll(() => document.querySelector(".breadcrumb")?.textContent).toBe("活動紀錄");
    expect(document.querySelectorAll(".breadcrumb button")).toHaveLength(0);
  });
});

describe("the vault menu's 活動紀錄", () => {
  const more = vaultMenuButton;

  test("comes after 離線存取… and opens the activity log", async () => {
    const { router } = await openActivity("/");

    await userEvent.click(more());
    const item = page.getByRole("menuitem", { name: "活動紀錄" });
    await expect.element(item).toBeVisible();
    const menu = item.element().closest('[role="menu"]') ?? panic("no menu");
    const items = [...menu.querySelectorAll('[role="menuitem"]')].map(
      (each) => each.textContent?.replace(/\s+/g, " ").trim() ?? "",
    );
    expect(items.indexOf("活動紀錄")).toBe(items.indexOf("離線存取…") + 1);
    await userEvent.click(item);

    await expect.poll(() => addressOf(router)).toBe("/activity");
    await expect.element(page.getByRole("heading", { name: "活動紀錄", level: 1 })).toBeVisible();
  });

  test("is reached from the keyboard", async () => {
    const { router } = await openActivity("/");

    more().element().focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("menuitem", { name: "離線存取…" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("menuitem", { name: "活動紀錄" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => addressOf(router)).toBe("/activity");
  });

  test("is not there for a vault on this computer, which has no activity log", async () => {
    const { router } = await renderApp(
      "/activity",
      fakeVaultSource({ start: { _tag: "Ready", vault: createSampleVault() } }),
    );

    await expect.poll(() => addressOf(router)).toBe("/");
    await userEvent.click(more());
    await expect.element(page.getByRole("menuitem", { name: "切換筆記庫…" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "活動紀錄" }).query()).toBeNull();
  });
});

describe("the sync status's 活動紀錄", () => {
  const openSyncStatus = async () => {
    await userEvent.click(page.getByRole("button", { name: "已同步" }));
    return page.getByRole("dialog", { name: "同步狀態" });
  };

  test("sums up the latest entry and opens the activity log", async () => {
    const { router } = await openActivity("/");

    const details = await openSyncStatus();
    await expect.element(details.getByText("最近：09:05 另存 1 份衝突副本")).toBeVisible();
    await userEvent.click(details.getByRole("link", { name: "活動紀錄" }));

    await expect.poll(() => addressOf(router)).toBe("/activity");
    await expect.element(page.getByRole("heading", { name: "活動紀錄", level: 1 })).toBeVisible();
    expect(page.getByRole("dialog", { name: "同步狀態" }).query()).toBeNull();
  });

  test("is the last thing in the details, after the note on the folder on this computer too", async () => {
    const vault = await vaultWithActivity();
    // As a vault synced to a folder on this computer shows its sync status.
    const synced = { ...vault, remote: { ...vault.remote, localFolder: "日記本" } };
    await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault: synced } }), {
      clock: createManualClock(TODAY),
    });

    const details = await openSyncStatus();
    await expect.element(details.getByText(/Kushi 關著時不同步/)).toBeVisible();

    expect(details.element().lastElementChild?.querySelector("a")?.textContent).toBe("活動紀錄");
  });
});
