import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeKushiServer, type FakeKushiServer } from "../adapters/fake-kushi-server.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { type SettingStore, withKushiServer } from "../adapters/kushi-server-source.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { blankOfTree, drop, droppedFile, droppedFolder } from "./drop-testing.ts";
import {
  asksToConfirmLeaving,
  renderApp,
  showFileTreeIn,
  signInProgress,
  unmountApps,
} from "./testing.tsx";

/** The IndexedDB databases the tests made, deleted after each test. */
const caches: string[] = [];

const deleteCache = (name: string) =>
  new Promise((resolve) => {
    indexedDB.deleteDatabase(name).onsuccess = resolve;
  });

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("工作"));

afterEach(async () => {
  unmountApps();
  localStorage.clear();
  await Promise.all(caches.splice(0).map(deleteCache));
});

const APP_ORIGIN = "https://app.kushi.test";

/** Settings kept in memory, as localStorage would keep them across visits. */
const memorySettings = (): SettingStore => {
  const stored = new Map<string, string>();
  return {
    read: (key) => stored.get(key),
    write: (key, value) => {
      if (value === undefined) stored.delete(key);
      else stored.set(key, value);
    },
  };
};

type Device = { readonly settings: SettingStore; readonly cache: string };

const newDevice = (): Device => {
  const cache = `kushi-cache-test-${crypto.randomUUID()}`;
  caches.push(cache);
  return { settings: memorySettings(), cache };
};

const visit = (
  server: FakeKushiServer,
  device: Device,
  options: { readonly callback?: string; readonly redirects?: string[] } = {},
): VaultSource =>
  withKushiServer(fakeVaultSource({}), {
    appOrigin: APP_ORIGIN,
    fetch: server.fetch,
    openVault: server.openVault,
    settings: device.settings,
    cache: device.cache,
    redirect: (url) => options.redirects?.push(url),
    callback: options.callback,
  });

/** Signs in to `server` on a new device and opens the app; returns the device, to open it again. */
const signIn = async (server: FakeKushiServer): Promise<Device> => {
  const device = newDevice();
  const redirects: string[] = [];
  await renderApp("/", visit(server, device, { redirects }));
  await userEvent.click(page.getByRole("button", { name: "連到 Kushi 伺服器" }));
  await userEvent.fill(page.getByRole("textbox", { name: "伺服器網址" }), server.origin);
  // Enter in the address field, not a click on 登入: in Firefox under Playwright the
  // click's mousedown is sometimes lost after a fill, so the form never submits (#174).
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => signInProgress(redirects, []))
    .toEqual(expect.objectContaining({ redirects: 1 }));
  const callback = server.approve(redirects[0] ?? "");
  unmountApps();
  await renderApp("/", visit(server, device, { callback }));
  return device;
};

/** Every folder and file on the server's vault, one path each, folders ending in `/`, sorted. */
const serverPaths = async (server: FakeKushiServer): Promise<string[]> => {
  const listed = await server.vault("工作").list();
  if (listed._tag === "Err") return panic("the memory server lists", listed.error);
  return listed.value.entries
    .map((entry) => (entry.kind === "folder" ? `${entry.path}/` : entry.path))
    .toSorted();
};

const textOn = async (server: FakeKushiServer, path: string) => {
  const read = await server.vault("工作").read(notePath(path));
  if (read._tag === "Err") return undefined;
  const text = decodeUtf8(read.value.content);
  return text._tag === "Ok" ? text.value : undefined;
};

const dialog = () => page.getByRole("dialog");
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");
const statusText = () => document.querySelector(".sync-status")?.textContent ?? undefined;
const detailsText = () => document.querySelector(".sync-details")?.textContent ?? "";

const work = { 工作: { files: { "收件匣.md": "", "專案/路線圖.md": "# 路線圖\n" } } };

/** An Obsidian folder: two notes, one in a subfolder, a picture and an empty folder. */
const obsidian = () =>
  droppedFolder("Obsidian 筆記", [
    droppedFile("a.md", "# a\n"),
    droppedFolder("日記", [droppedFile("b.md", "# b\n")]),
    droppedFolder("空的", []),
    droppedFile("圖.png", "PNG"),
  ]);

const imported = [
  "Obsidian 筆記/",
  "Obsidian 筆記/a.md",
  "Obsidian 筆記/日記/",
  "Obsidian 筆記/日記/b.md",
  "Obsidian 筆記/空的/",
  "Obsidian 筆記/圖.png",
];

/** Drops `obsidian()` on the blank part of the tree and confirms it. */
const importObsidian = async () => {
  await expect.element(page.getByRole("treeitem", { name: "專案" })).toBeVisible();
  drop(blankOfTree(), [obsidian()]);
  await userEvent.click(dialog().getByRole("button", { name: "匯入" }));
};

describe("importing into a vault on a Kushi server", () => {
  test("puts the same structure on the server, shows 匯入中 while it runs, and tells when done", async () => {
    const server = fakeKushiServer({ vaults: work });
    await signIn(server);
    server.holdCreatesAfter(1);
    await importObsidian();

    await expect.poll(statusText).toMatch(/^匯入中 \d+%$/);
    expect(asksToConfirmLeaving()).toBe(true);
    await userEvent.click(page.getByRole("button", { name: /^匯入中/ }));
    await expect.poll(detailsText).toContain("正在匯入「Obsidian 筆記」");
    await expect.poll(detailsText).toMatch(/1 \/ 3 個檔案/);
    await expect
      .poll(detailsText)
      .toContain("關掉 Kushi 時暫停，下次打開，再拖一次同一個目錄就接著匯入。");
    expect(document.querySelector(".sync-details progress")).not.toBeNull();
    // What came in already is in the tree.
    await expect.element(page.getByRole("treeitem", { name: "Obsidian 筆記" })).toBeVisible();

    server.releaseCreates();
    await expect.poll(noticeText).toBe("已把 2 篇筆記和 1 個其他檔案匯入「工作」。");
    expect(await serverPaths(server)).toEqual(
      ["收件匣.md", "專案/", "專案/路線圖.md", ...imported].toSorted(),
    );
    expect(await textOn(server, "Obsidian 筆記/日記/b.md")).toBe("# b\n");
    await expect.poll(statusText).toBe("已同步");
    expect(asksToConfirmLeaving()).toBe(false);
  });

  test("keeps a file on the server with other content and saves the import beside it; skips the same content", async () => {
    const server = fakeKushiServer({
      vaults: { 工作: { files: { "aaa/same.md": "一樣", "aaa/ccc.md": "原本的" } } },
    });
    await signIn(server);
    await expect.element(page.getByRole("treeitem", { name: "aaa" })).toBeVisible();
    drop(blankOfTree(), [
      droppedFolder("aaa", [droppedFile("same.md", "一樣"), droppedFile("ccc.md", "新的")]),
    ]);
    await userEvent.click(dialog().getByRole("button", { name: "匯入" }));
    await expect
      .poll(noticeText)
      .toMatch(
        /^已把 1 篇筆記匯入「工作」。1 篇和已有的筆記同名但內容不同，另存成「…（匯入 \d\d-\d\d \d\d\.\d\d）」。$/,
      );
    expect(await textOn(server, "aaa/ccc.md")).toBe("原本的");
    expect(await textOn(server, "aaa/same.md")).toBe("一樣");
    const copies = (await serverPaths(server)).filter((path) => path.startsWith("aaa/ccc（匯入 "));
    expect(copies).toHaveLength(1);
    expect(await textOn(server, copies[0] ?? "")).toBe("新的");
  });

  test("dropped again after Kushi closed halfway, it ends as one import would, with nothing twice", async () => {
    const server = fakeKushiServer({ vaults: work });
    const device = await signIn(server);
    server.holdCreatesAfter(2);
    await importObsidian();
    await expect.poll(statusText).toMatch(/^匯入中/);
    await expect
      .poll(async () => (await serverPaths(server)).filter((path) => imported.includes(path)))
      .toHaveLength(imported.length - 1);
    // The last file is on its way: closed any sooner, its create could come after
    // dropHeldCreates and go through.
    await expect.poll(server.heldCreates).toBe(1);

    // Kushi closes; what it was sending never arrives.
    unmountApps();
    server.dropHeldCreates();
    await renderApp("/", visit(server, device));
    await importObsidian();
    // Only the file that never arrived goes in; the rest are the same and skipped.
    await expect.poll(noticeText).toMatch(/^已把 1 (篇筆記|個其他檔案)匯入「工作」。$/);
    expect(await serverPaths(server)).toEqual(
      ["收件匣.md", "專案/", "專案/路線圖.md", ...imported].toSorted(),
    );
    expect(await textOn(server, "Obsidian 筆記/a.md")).toBe("# a\n");
  });

  test("a file the server refuses as too large is listed with its size; the vault stays online and the rest come in", async () => {
    const server = fakeKushiServer({
      vaults: work,
      limits: { attachment: 20, note: 10, unhashedUpload: 20 },
    });
    await signIn(server);
    await expect.element(page.getByRole("treeitem", { name: "專案" })).toBeVisible();
    drop(blankOfTree(), [
      droppedFolder("資料", [
        droppedFile("a.png", "PNG"),
        droppedFile("錄影.mp4", "x".repeat(30)),
        droppedFile("b.png", "PNG"),
        droppedFile("c.png", "PNG"),
      ]),
    ]);
    await userEvent.click(dialog().getByRole("button", { name: "匯入" }));

    await expect
      .poll(noticeText)
      .toBe(
        "已把 3 個其他檔案匯入「工作」。這 1 個檔案超過 20 B 的上限，沒有匯入：錄影.mp4（30 B）關閉",
      );
    expect((await serverPaths(server)).filter((path) => path.startsWith("資料/"))).toEqual([
      "資料/",
      "資料/a.png",
      "資料/b.png",
      "資料/c.png",
    ]);
    await expect.poll(statusText).toBe("已同步");
  });

  test("a file the server errs on is not imported; the vault stays online and the rest come in", async () => {
    const server = fakeKushiServer({ vaults: work });
    await signIn(server);
    server.failCreatesOf("資料/a.png");
    await expect.element(page.getByRole("treeitem", { name: "專案" })).toBeVisible();
    drop(blankOfTree(), [
      droppedFolder("資料", [
        droppedFile("a.png", "PNG"),
        droppedFile("b.png", "PNG"),
        droppedFile("c.png", "PNG"),
        droppedFile("d.png", "PNG"),
        droppedFile("e.png", "PNG"),
      ]),
    ]);
    await userEvent.click(dialog().getByRole("button", { name: "匯入" }));

    await expect.poll(noticeText).toBe("已把 4 個其他檔案匯入「工作」。1 個檔案沒有匯入。關閉");
    expect((await serverPaths(server)).filter((path) => path.startsWith("資料/"))).toEqual([
      "資料/",
      "資料/b.png",
      "資料/c.png",
      "資料/d.png",
      "資料/e.png",
    ]);
    await expect.poll(statusText).toBe("已同步");
  });
});
