import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeKushiServer, type FakeKushiServer } from "../adapters/fake-kushi-server.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { type SettingStore, withKushiServer } from "../adapters/kushi-server-source.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import type { MemoryServerSeed } from "@kushi/core/sync/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { askToDelete, deleteEntry, dialog, dialogButton, pressDelete } from "./delete-testing.ts";
import {
  addressOf,
  chooseInVaultMenu,
  loggingFetch,
  openCommandPalette,
  paletteRows,
  previewsShown,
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
beforeEach(() => showFileTreeIn("日記本", "工作", "日常"));

afterEach(async () => {
  unmountApps();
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

/** One device: its settings, and its local cache in an IndexedDB database of its own. */
type Device = { readonly settings: SettingStore; readonly cache: string };

const newDevice = (): Device => {
  const cache = `kushi-cache-test-${crypto.randomUUID()}`;
  caches.push(cache);
  return { settings: memorySettings(), cache };
};

/** One visit to the app on `device`: a fresh source over the same server, settings and cache. */
const visit = (
  server: FakeKushiServer,
  device: Device,
  options: {
    readonly callback?: string;
    readonly redirects?: string[];
    readonly requests?: string[];
  } = {},
): VaultSource =>
  withKushiServer(fakeVaultSource({}), {
    appOrigin: APP_ORIGIN,
    fetch:
      options.requests === undefined ? server.fetch : loggingFetch(server.fetch, options.requests),
    openVault: server.openVault,
    settings: device.settings,
    cache: device.cache,
    redirect: (url) => options.redirects?.push(url),
    callback: options.callback,
  });

const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

/** Signs in to `server` on `device` and opens the app at `path`. */
const signIn = async (server: FakeKushiServer, device: Device, path = "/") => {
  const redirects: string[] = [];
  const requests: string[] = [];
  await renderApp("/", visit(server, device, { redirects, requests }));
  await userEvent.click(page.getByRole("button", { name: "連到 Kushi 伺服器" }));
  await userEvent.fill(page.getByRole("textbox", { name: "伺服器網址" }), server.origin);
  // Enter in the address field, not a click on 登入: in Firefox under Playwright the
  // click's mousedown is sometimes lost after a fill, so the form never submits (#174).
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => signInProgress(redirects, requests))
    .toEqual(expect.objectContaining({ redirects: 1 }));
  const callback = server.approve(redirects[0] ?? "");
  unmountApps();
  const clock = createManualClock();
  const app = await renderApp(path, visit(server, device, { callback }), { clock });
  return { ...app, clock };
};

/** Opens the app again on `device`, as a later visit would. */
const comeBack = async (server: FakeKushiServer, device: Device, path = "/") => {
  unmountApps();
  const clock = createManualClock();
  const app = await renderApp(path, visit(server, device), { clock });
  return { ...app, clock };
};

/** The device loses its connection, and the browser says so. */
const goOffline = (server: FakeKushiServer) => {
  server.setOffline(true);
  window.dispatchEvent(new Event("offline"));
};

/** The device has its connection back, and the browser says so. */
const goOnline = (server: FakeKushiServer) => {
  server.setOffline(false);
  window.dispatchEvent(new Event("online"));
};

const diary: Readonly<Record<string, MemoryServerSeed>> = {
  日記本: {
    files: { "a.md": "# 甲\n", "日記/散步.md": "# 散步\n", "日記/b.md": "# 乙\n" },
  },
};

const textOn = async (server: FakeKushiServer, path: string) => {
  const read = await server.vault("日記本").read(notePath(path));
  if (read._tag === "Err") return undefined;
  const text = decodeUtf8(read.value.content);
  return text._tag === "Ok" ? text.value : undefined;
};

/** The paths of the folders in the vault on the server. */
const foldersOn = async (server: FakeKushiServer) => {
  const listed = await server.vault("日記本").list();
  if (listed._tag === "Err") return [];
  return listed.value.entries.flatMap((entry) => (entry.kind === "folder" ? [entry.path] : []));
};

describe("offline on a Kushi server", () => {
  test("an edit made offline is sent once the server can be reached again", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { clock } = await signIn(server, newDevice(), "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    goOffline(server);
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    clock.advance(1000);
    await expect.poll(editorText).toBe("# 新甲\n");
    expect(await textOn(server, "a.md")).toBe("# 甲\n");
    goOnline(server);
    await expect.poll(() => textOn(server, "a.md")).toBe("# 新甲\n");
  });

  test("an edit made offline in one tab shows at once in another with the note open, which writes on", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    const textIn = (tab: HTMLElement) =>
      Array.from(tab.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
    const typeAtStart = async (tab: HTMLElement, text: string) => {
      await userEvent.click(tab.querySelector(".kushi-editor-text") ?? panic("no editor"));
      await userEvent.keyboard(`{ControlOrMeta>}{Home}{/ControlOrMeta}${text}`);
    };
    const first = await signIn(server, device, "/n/a.md");
    const clock = createManualClock();
    // Beside the first, in the same page: another tab as far as the vault can tell.
    const { container } = await renderApp("/n/a.md", visit(server, device), { clock });
    const second = { container, clock };
    for (const tab of [first, second]) {
      // Side by side, so both can be clicked.
      Object.assign(tab.container.style, { height: "50vh", overflow: "hidden" });
      await expect.poll(() => textIn(tab.container)).toBe("# 甲\n");
    }
    goOffline(server);

    await typeAtStart(first.container, "新");
    first.clock.advance(1000);
    await expect.poll(() => textIn(second.container)).toBe("# 新甲\n");

    goOnline(server);
    await expect.poll(() => textOn(server, "a.md")).toBe("# 新甲\n");
    await typeAtStart(second.container, "再");
    second.clock.advance(1000);
    await expect.poll(() => textOn(server, "a.md")).toBe("# 再新甲\n");
    await expect.poll(() => textIn(first.container)).toBe("# 再新甲\n");
    expect(noticeText()).toBe("");
    const listed = await server.vault("日記本").list();
    expect(listed._tag === "Ok" ? listed.value.entries.map((entry) => entry.path) : listed).toEqual(
      expect.not.arrayContaining([expect.stringContaining("衝突")]),
    );
  });

  test("a note created offline is sent once the server can be reached again, edits and all", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    await signIn(server, device);
    await expect.element(row("a")).toBeVisible();
    expect(await textOn(server, "新的.md")).toBeUndefined();
    goOffline(server);
    const { clock } = await comeBack(server, device);
    await expect.element(row("a")).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await userEvent.keyboard("新的{Enter}");
    await expect.poll(() => document.activeElement?.matches(".kushi-editor-text")).toBe(true);
    await userEvent.keyboard("離線寫的");
    clock.advance(1000);
    await expect.element(row("新的")).toBeVisible();
    goOnline(server);
    await expect.poll(() => textOn(server, "新的.md")).toBe("離線寫的");
  });

  test("新增目錄 works offline, the folder sent once the server can be reached again", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("日記")).toBeVisible();
    goOffline(server);
    await userEvent.click(row("日記"), { button: "right" });
    const newFolder = page.getByRole("menuitem", { name: "新增目錄" });
    await expect.element(newFolder).not.toHaveAttribute("aria-disabled");
    await userEvent.click(newFolder);
    await userEvent.keyboard("散文{Enter}");
    await expect.element(row("散文")).toBeVisible();
    expect(await foldersOn(server)).not.toContain("日記/散文");
    goOnline(server);
    await expect.poll(() => foldersOn(server)).toContain("日記/散文");
  });

  test("新增筆記 works offline, the note name not to be typed: the caret goes to the text, a notice saying why", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { router } = await signIn(server, newDevice());
    await expect.element(row("日記")).toBeVisible();
    goOffline(server);
    await userEvent.click(row("日記"), { button: "right" });
    const newNote = page.getByRole("menuitem", { name: "新增筆記" });
    await expect.element(newNote).not.toHaveAttribute("aria-disabled");
    await userEvent.click(newNote);
    await expect.poll(() => addressOf(router)).toBe("/n/日記/未命名.md");
    await expect.element(row("未命名")).toBeVisible();
    await expect.poll(() => document.activeElement?.matches(".kushi-editor-text")).toBe(true);
    await expect.poll(noticeText).toBe("離線時無法改名。");
    const name = page.getByRole("textbox", { name: "筆記名稱" });
    expect(name.element().getAttribute("contenteditable")).toBe("false");
    goOnline(server);
    await expect.poll(() => textOn(server, "日記/未命名.md")).toBe("");
  });

  test.each([
    [
      "the sidebar's ＋ 新增筆記",
      () => userEvent.click(page.getByRole("button", { name: "新增筆記", exact: true })),
    ],
    [
      "the command palette's 新增筆記",
      async () => {
        await openCommandPalette();
        await userEvent.keyboard("新增筆記{Enter}");
      },
    ],
  ])(
    "%s works offline as the menu's: the caret in the text, a notice saying why",
    async (_, makeNote) => {
      const server = fakeKushiServer({ vaults: diary });
      const { router } = await signIn(server, newDevice());
      await expect.element(row("日記")).toBeVisible();
      goOffline(server);
      await expect.poll(() => document.querySelector(".sync-status")?.textContent).toBe("離線");
      await makeNote();
      await expect.poll(() => addressOf(router)).toBe("/n/未命名.md");
      await expect.poll(() => document.activeElement?.matches(".kushi-editor-text")).toBe(true);
      await expect.poll(noticeText).toBe("離線時無法改名。");
      goOnline(server);
      await expect.poll(() => textOn(server, "未命名.md")).toBe("");
    },
  );

  test("offline, 改名 and 搬移到… are off, saying why", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("a")).toBeVisible();
    goOffline(server);
    await userEvent.click(row("a"), { button: "right" });
    const rename = page.getByRole("menuitem", { name: /改名/ });
    await expect.element(rename).toHaveAttribute("aria-disabled", "true");
    await expect.element(rename).toHaveAccessibleDescription("離線時無法改名");
    await expect
      .element(page.getByRole("menuitem", { name: /搬移到/ }))
      .toHaveAttribute("aria-disabled", "true");
    // Forced: Playwright takes an aria-disabled item for not clickable.
    await userEvent.click(rename, { force: true });
    expect(page.getByRole("textbox", { name: "新的名稱" }).query()).toBeNull();
  });

  test("offline, the note's ⋯ lists 改名 and 搬移到… off, saying why, and the command palette leaves them out", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice(), "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    goOffline(server);
    await expect.poll(() => document.querySelector(".sync-status")?.textContent).toBe("離線");
    await userEvent.click(page.getByRole("button", { name: "這篇筆記的選單" }));
    const rename = page.getByRole("menuitem", { name: "改名", exact: true });
    const move = page.getByRole("menuitem", { name: "搬移到…", exact: true });
    await expect.element(rename).toHaveAttribute("aria-disabled", "true");
    await expect.element(rename).toHaveAccessibleDescription("離線時無法改名");
    await expect.element(move).toHaveAttribute("aria-disabled", "true");
    await expect.element(move).toHaveAccessibleDescription("離線時無法改名");
    await expect
      .element(page.getByRole("menuitem", { name: "列印…" }))
      .not.toHaveAttribute("aria-disabled");
    // Forced: Playwright takes an aria-disabled item for not clickable.
    await userEvent.click(rename, { force: true });
    await userEvent.click(move, { force: true });
    expect(page.getByRole("textbox", { name: "筆記名稱" }).element()).not.toBe(
      document.activeElement,
    );
    expect(page.getByRole("dialog").query()).toBeNull();

    await userEvent.keyboard("{Escape}");
    await openCommandPalette();
    const rows = paletteRows();
    expect(rows).not.toContain("改名");
    expect(rows).not.toContain("搬移到…");
  });

  test("offline, creating an integration key is off, saying why", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("a")).toBeVisible();
    goOffline(server);
    await userEvent.click(row("a"), { button: "right" });
    const create = page.getByRole("menuitem", { name: /整合金鑰/ });
    await expect.element(create).toHaveAttribute("aria-disabled", "true");
    await expect.element(create).toHaveAccessibleDescription("離線時無法建立整合金鑰");
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    // Forced: Playwright takes an aria-disabled item for not clickable.
    await userEvent.click(create, { force: true });
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  test("offline, F2 on a row says renaming waits for the connection", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("a")).toBeVisible();
    goOffline(server);
    // A folder: clicking it opens it, focus staying on its row.
    await userEvent.click(row("日記"));
    await userEvent.keyboard("{F2}");
    await expect.poll(noticeText).toBe("離線時無法改名。");
    expect(page.getByRole("textbox", { name: "新的名稱" }).query()).toBeNull();
  });

  test("offline, clicking the note name says renaming waits for the connection, and it cannot be edited", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice(), "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    goOffline(server);
    const name = page.getByRole("textbox", { name: "筆記名稱" });
    await userEvent.click(name);
    await expect.poll(noticeText).toBe("離線時無法改名。");
    expect(name.element().getAttribute("contenteditable")).toBe("false");
    await userEvent.keyboard("乙{Enter}");
    expect(name.element().textContent).toBe("a");
  });

  test("offline, ↑ on the text's first line moves the caret as usual, the note name not taking it", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice(), "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    goOffline(server);
    await userEvent.click(editor());
    await userEvent.keyboard("{Control>}{End}{/Control}{ArrowUp}{ArrowRight}");
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.keyboard("乙");
    // The browser puts the caret at the row's start, after the heading's mark.
    await expect.poll(editorText).toBe("# 乙甲\n");
    expect(page.getByRole("textbox", { name: "筆記名稱" }).element().textContent).toBe("a");
  });

  test("back online, 改名 works again", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("a")).toBeVisible();
    goOffline(server);
    goOnline(server);
    await userEvent.click(row("a"), { button: "right" });
    await expect
      .element(page.getByRole("menuitem", { name: /改名/ }))
      .not.toHaveAttribute("aria-disabled", "true");
  });

  test("a note opened before opens offline on a later visit, from the cache", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    await signIn(server, device, "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    server.setOffline(true);
    await comeBack(server, device, "/n/a.md");
    await expect.element(row("日記")).toBeVisible();
    await expect.poll(editorText).toBe("# 甲\n");
  });

  test("a cache the browser cleared is built again from the server", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    await signIn(server, device, "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    unmountApps();
    await deleteCache(device.cache);
    await comeBack(server, device, "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    server.setOffline(true);
    await comeBack(server, device, "/n/a.md");
    await expect.element(row("日記")).toBeVisible();
    await expect.poll(editorText).toBe("# 甲\n");
  });
});

describe("deleting a file of a vault on a Kushi server", () => {
  /** The files in the server's trash, by the path each was at. */
  const trashOn = async (server: FakeKushiServer) => {
    const trash = await server.vault("日記本").trash();
    return trash._tag === "Ok" ? trash.value : panic("the trash does not read", trash.error);
  };
  const trashedOn = async (server: FakeKushiServer) =>
    (await trashOn(server)).map((file) => file.path);

  /** The text of the only file in the server's trash, put back to read it. */
  const trashedText = async (server: FakeKushiServer) => {
    const [file, ...more] = await trashOn(server);
    if (file === undefined || more.length > 0) return panic("not one file in the trash");
    await server.vault("日記本").restoreTrashed(file.id);
    return textOn(server, file.path);
  };

  /** What the server's activity log says happened, newest first. */
  const eventsOn = async (server: FakeKushiServer) => {
    const log = await server.vault("日記本").activity();
    return log._tag === "Ok" ? log.value.entries.map((entry) => entry.event) : [];
  };

  /** Another device writes `text` over `a.md`. */
  const writeElsewhere = async (server: FakeKushiServer, text: string) => {
    const phone = server.vault("日記本").asDevice("手機");
    const read = await phone.read(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable", read.error);
    return phone.write(notePath("a.md"), encodeUtf8(text), read.value.version);
  };

  /** Types 新 in the open a.md, not written yet. */
  const typeInOpenNote = async () => {
    await expect.poll(editorText).toBe("# 甲\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(editorText).toBe("# 新甲\n");
  };

  test("puts it in the server's trash, logged as deleted, and says so in the remote words", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await askToDelete("a");
    await expect.element(page.getByRole("dialog", { name: "刪除「a」？" })).toBeVisible();
    await expect.element(dialog()).toHaveAccessibleDescription("會移到垃圾桶，30 天內可以還原。");

    await userEvent.click(dialogButton("刪除"));

    await expect.poll(noticeText).toBe("已把「a」移到垃圾桶。");
    expect(await trashedOn(server)).toEqual(["a.md"]);
    expect(await foldersOn(server)).toEqual(["日記"]);
    expect(await eventsOn(server)).toEqual([{ type: "delete", path: "a.md", kind: "file" }]);
    expect(row("a").query()).toBeNull();
  });

  test("changed on another device just before the server takes the deletion, it is read and deleted again", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await askToDelete("a");
    server.beforeNextDelete(() => writeElsewhere(server, "手機寫的"));
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(noticeText).toBe("已把「a」移到垃圾桶。");
    expect(await trashedText(server)).toBe("手機寫的");
  });

  test("renamed on another device while the dialog is open: nothing is deleted, and it says so", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await askToDelete("a");
    const phone = server.vault("日記本").asDevice("手機");
    await phone.move(notePath("a.md"), notePath("甲.md"), { links: "keep" });
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(noticeText).toContain("「a」已經不在原來的位置，沒有刪除。");
    expect(await trashedOn(server)).toEqual([]);
    expect(await textOn(server, "甲.md")).toBe("# 甲\n");
  });

  test("the open note is saved first, then the main area is empty, the note not in the recent notes", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { router } = await signIn(server, newDevice(), "/n/a.md");
    await typeInOpenNote();
    await deleteEntry("a");
    await expect.poll(noticeText).toBe("已把「a」移到垃圾桶。");
    await expect.poll(() => addressOf(router)).toBe("/");
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(page.getByRole("dialog", { name: "快速切換" })).toBeVisible();
    expect(paletteRows()).not.toContain("a");
    expect(await trashedText(server)).toBe("# 新甲\n");
  });

  test("offline, it goes off the tree at once, still after the page loads again, and into the trash once back", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    await signIn(server, device);
    await expect.element(row("a")).toBeVisible();
    goOffline(server);
    // The key asks as the menu does.
    row("a").element().focus();
    await pressDelete();
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(noticeText).toBe("已把「a」移到垃圾桶。");
    expect(row("a").query()).toBeNull();
    expect(await textOn(server, "a.md")).toBe("# 甲\n");

    await comeBack(server, device);
    await expect.element(row("日記")).toBeVisible();
    expect(row("a").query()).toBeNull();
    await expect
      .poll(() => document.querySelector(".sync-status")?.textContent)
      .toBe("離線 · 1 筆待送");

    goOnline(server);
    await expect.poll(() => trashedOn(server)).toEqual(["a.md"]);
    expect(await textOn(server, "a.md")).toBeUndefined();
  });

  test("offline, the open note is saved first: the trash holds what was typed last", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { router } = await signIn(server, newDevice(), "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    goOffline(server);
    await typeInOpenNote();
    await deleteEntry("a");
    await expect.poll(noticeText).toBe("已把「a」移到垃圾桶。");
    await expect.poll(() => addressOf(router)).toBe("/");
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();

    goOnline(server);
    await expect.poll(() => trashedOn(server)).toEqual(["a.md"]);
    expect(await trashedText(server)).toBe("# 新甲\n");
    expect(row("a").query()).toBeNull();
  });

  test("deleted offline but changed on another device meanwhile, it stays, is on the tree again, and is reported", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("a")).toBeVisible();
    goOffline(server);
    await deleteEntry("a");
    await expect.poll(noticeText).toBe("已把「a」移到垃圾桶。");
    await writeElsewhere(server, "手機寫的");

    goOnline(server);

    await expect.element(row("a")).toBeVisible();
    await expect
      .poll(() => eventsOn(server))
      .toContainEqual({
        type: "unsynced",
        path: "a.md",
        reason: { _tag: "ChangedElsewhere" },
      });
    expect(await textOn(server, "a.md")).toBe("手機寫的");
    expect(await trashedOn(server)).toEqual([]);
  });

  /** 日記 with an empty folder in it, beside a.md. */
  const diaryWithEmpty = () =>
    fakeKushiServer({
      vaults: {
        日記本: {
          files: { "a.md": "# 甲\n", "日記/散步.md": "# 散步\n", "日記/b.md": "# 乙\n" },
          folders: ["日記/空的/更裡面"],
        },
      },
    });

  test("a folder: every file in it is in the server's trash, the folder gone, empty ones too", async () => {
    const server = diaryWithEmpty();
    await signIn(server, newDevice());
    await askToDelete("日記");
    await expect
      .element(page.getByRole("dialog", { name: "刪除目錄「日記」和裡面的 2 個檔案？" }))
      .toBeVisible();
    await expect.element(dialog()).toHaveAccessibleDescription(/^會移到垃圾桶，30 天內可以還原。/u);

    await userEvent.click(dialogButton("刪除"));

    await expect.poll(noticeText).toBe("已把「日記」移到垃圾桶。");
    expect((await trashedOn(server)).toSorted()).toEqual(["日記/b.md", "日記/散步.md"]);
    expect(await foldersOn(server)).toEqual([]);
    expect(row("日記").query()).toBeNull();
    expect(await textOn(server, "a.md")).toBe("# 甲\n");
  });

  test("a folder offline: it goes off the tree at once, and on the server once back", async () => {
    const server = diaryWithEmpty();
    await signIn(server, newDevice());
    await expect.element(row("日記")).toBeVisible();
    goOffline(server);
    await deleteEntry("日記");
    await expect.poll(noticeText).toBe("已把「日記」移到垃圾桶。");
    expect(row("日記").query()).toBeNull();
    expect(await trashedOn(server)).toEqual([]);

    goOnline(server);

    await expect.poll(() => foldersOn(server)).toEqual([]);
    expect((await trashedOn(server)).toSorted()).toEqual(["日記/b.md", "日記/散步.md"]);
    expect(row("日記").query()).toBeNull();
  });
});

describe("the previews of the note list (預覽)", () => {
  /** A vault the sidebar shows the note list of. */
  const listed: Readonly<Record<string, MemoryServerSeed>> = {
    清單: {
      files: {
        "打包清單.md": "書分三箱裝。\n",
        "展場平面圖.md": "# 展場平面圖\n走道留 1.5 公尺。\n",
      },
    },
  };
  const READ = { 打包清單: "書分三箱裝。", 展場平面圖: "走道留 1.5 公尺。" };
  const writeElsewhere = async (server: FakeKushiServer, path: string, text: string) => {
    const vault = server.vault("清單");
    const read = await vault.read(notePath(path));
    if (read._tag === "Err") return panic(`no ${path} on the server`);
    return vault.write(notePath(path), encodeUtf8(text), read.value.version);
  };

  test("are read in one request, and kept: read again only for a note another device changes", async () => {
    const server = fakeKushiServer({ vaults: listed });
    const device = newDevice();
    await signIn(server, device);
    await expect.poll(previewsShown).toEqual(READ);
    expect(server.batchReads()).toHaveLength(1);
    await writeElsewhere(server, "打包清單.md", "在手機改的\n");
    await expect.poll(previewsShown).toEqual({ ...READ, 打包清單: "在手機改的" });
    expect(server.batchReads().slice(1)).toEqual([["打包清單.md"]]);

    await comeBack(server, device);
    await expect.poll(previewsShown).toEqual({ ...READ, 打包清單: "在手機改的" });
    expect(server.batchReads()).toHaveLength(2);
    expect(server.reads()).toEqual([]);
  });

  test("offline are those read before, whose notes open; one never downloaded says so until it is", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [`第 ${index + 1} 篇.md`, "走道留 1.5 公尺。\n"]),
    );
    const server = fakeKushiServer({ vaults: { 清單: { files } } });
    const device = newDevice();
    /** The preview of the row at the top of the list, or of the last one, far from the view. */
    const previewAt = (at: 0 | -1) => Object.values(previewsShown()).at(at);
    await signIn(server, device);
    await expect.poll(() => previewAt(0)).toBe("走道留 1.5 公尺。");
    expect(previewAt(-1)).toBe("");

    server.setOffline(true);
    const { clock } = await comeBack(server, device);
    await expect.poll(() => previewAt(0)).toBe("走道留 1.5 公尺。");
    const rows = page.getByRole("navigation", { name: "筆記清單" }).getByRole("link");
    await userEvent.click(rows.first());
    await expect.poll(editorText).toBe("走道留 1.5 公尺。\n");
    rows.last().element().scrollIntoView();
    await expect
      .poll(() => {
        // Rows that come near soon after others wait a moment to be read.
        clock.advance(100);
        return previewAt(-1);
      })
      .toBe("還沒下載");
    goOnline(server);
    await expect.poll(() => previewAt(-1)).toBe("走道留 1.5 公尺。");
  });
});

describe("離線存取", () => {
  const twoVaults: Readonly<Record<string, MemoryServerSeed>> = {
    工作: { files: { "a.md": "# 甲\n", "專案/路線圖.md": "# 路線圖\n" } },
    日常: { files: { "b.md": "# 乙\n", "散步.md": "# 散步\n" } },
  };
  const option = (name: string) => page.getByRole("radio", { name: new RegExp(`^${name}`) });
  const KEEP_OPENED = "只存看過的筆記";
  const KEEP_ALL = "在這個瀏覽器存下全部筆記";

  const openOfflineAccess = async () => {
    await chooseInVaultMenu("離線存取…");
  };

  /** Switches to `vault` from the vault list. */
  const switchVault = async (vault: string) => {
    await chooseInVaultMenu("切換筆記庫…");
    await userEvent.click(page.getByRole("button", { name: vault }));
  };

  /** Signs in on `device` and picks `vault` among the server's vaults. */
  const signInTo = async (server: FakeKushiServer, device: Device, vault: string) => {
    const app = await signIn(server, device);
    await userEvent.click(page.getByRole("button", { name: vault }));
    return app;
  };

  test("asks how much of the vault this device keeps, keeping only the notes seen at first", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await openOfflineAccess();
    const offlineAccess = page.getByRole("dialog", { name: "在這台裝置上，「日記本」要存多少？" });
    await expect.element(offlineAccess).toBeVisible();
    await expect.element(option(KEEP_OPENED)).toBeChecked();
    await expect.element(option(KEEP_ALL)).not.toBeChecked();
    await userEvent.click(page.getByRole("button", { name: "取消" }));
    await expect.element(offlineAccess).not.toBeInTheDocument();
    expect(server.batchReads()).toEqual([]);
  });

  test("取消 leaves it as it was", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await openOfflineAccess();
    await userEvent.click(option(KEEP_ALL));
    await userEvent.click(page.getByRole("button", { name: "取消" }));
    await openOfflineAccess();
    await expect.element(option(KEEP_OPENED)).toBeChecked();
    expect(server.batchReads()).toEqual([]);
  });

  test("keeping every note in vault A opens a note of A never opened offline; vault B still keeps only the notes seen", async () => {
    const server = fakeKushiServer({ vaults: twoVaults });
    const device = newDevice();
    await signInTo(server, device, "工作");
    await expect.element(row("a")).toBeVisible();
    await openOfflineAccess();
    await userEvent.click(option(KEEP_ALL));
    await userEvent.click(page.getByRole("button", { name: "套用" }));
    await expect
      .poll(() => server.batchReads().flat().toSorted())
      .toEqual(["a.md", "專案/路線圖.md"]);
    expect(server.reads()).toEqual([]);

    await switchVault("日常");
    await expect.element(row("b")).toBeVisible();
    await openOfflineAccess();
    await expect.element(option(KEEP_OPENED)).toBeChecked();
    await userEvent.click(page.getByRole("button", { name: "取消" }));
    expect(server.batchReads().flat()).not.toContain("b.md");

    await switchVault("工作");
    await expect.element(row("a")).toBeVisible();
    server.setOffline(true);
    await comeBack(server, device, "/n/專案/路線圖.md");
    await expect.poll(editorText).toBe("# 路線圖\n");
    await openOfflineAccess();
    await expect.element(option(KEEP_ALL)).toBeChecked();
  });

  test("離線也能打開全部筆記 turned on before is, for the vault open now, 在這個瀏覽器存下全部筆記", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    device.settings.write("kushi-server-offline-all", "on");
    await signIn(server, device);
    await openOfflineAccess();
    await expect.element(option(KEEP_ALL)).toBeChecked();
    expect(device.settings.read("kushi-server-offline-all")).toBeUndefined();
  });
});
