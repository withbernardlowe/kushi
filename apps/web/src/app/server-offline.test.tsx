import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeKushiServer, type FakeKushiServer } from "../adapters/fake-kushi-server.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { type SettingStore, withKushiServer } from "../adapters/kushi-server-source.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import type { MemoryServerSeed } from "@kushi/core/sync/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { loggingFetch, renderApp, signInProgress, unmountApps } from "./testing.tsx";

/** The IndexedDB databases the tests made, deleted after each test. */
const caches: string[] = [];

const deleteCache = (name: string) =>
  new Promise((resolve) => {
    indexedDB.deleteDatabase(name).onsuccess = resolve;
  });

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
  withKushiServer(fakeVaultSource({ start: { _tag: "NoVault" } }), {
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
  document.querySelector<HTMLElement>("[contenteditable]") ?? panic("no editor on screen");

/** Signs in to `server` on `device` and opens the app at `path`. */
const signIn = async (server: FakeKushiServer, device: Device, path = "/") => {
  const redirects: string[] = [];
  const requests: string[] = [];
  await renderApp("/", visit(server, device, { redirects, requests }));
  await userEvent.click(page.getByRole("button", { name: "連到 Kushi 伺服器" }));
  await userEvent.fill(page.getByRole("textbox", { name: "伺服器網址" }), server.origin);
  await userEvent.click(page.getByRole("button", { name: "登入" }));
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

  test("a note created offline is sent once the server can be reached again, edits and all", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    await signIn(server, device);
    await expect.element(row("a.md")).toBeVisible();
    expect(await textOn(server, "新的.md")).toBeUndefined();
    goOffline(server);
    const { clock } = await comeBack(server, device);
    await expect.element(row("a.md")).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await userEvent.keyboard("新的{Enter}");
    await expect.poll(() => document.activeElement?.matches("[contenteditable]")).toBe(true);
    await userEvent.keyboard("離線寫的");
    clock.advance(1000);
    await expect.element(row("新的.md")).toBeVisible();
    goOnline(server);
    await expect.poll(() => textOn(server, "新的.md")).toBe("離線寫的");
  });

  test("offline, 改名 and 搬移到… are off, saying why", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("a.md")).toBeVisible();
    goOffline(server);
    await userEvent.click(row("a.md"), { button: "right" });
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

  test("offline, F2 on a row says renaming waits for the connection", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("a.md")).toBeVisible();
    goOffline(server);
    // A folder: clicking it opens it, focus staying on its row.
    await userEvent.click(row("日記"));
    await userEvent.keyboard("{F2}");
    await expect.poll(noticeText).toBe("離線時無法改名。");
    expect(page.getByRole("textbox", { name: "新的名稱" }).query()).toBeNull();
  });

  test("back online, 改名 works again", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, newDevice());
    await expect.element(row("a.md")).toBeVisible();
    goOffline(server);
    goOnline(server);
    await userEvent.click(row("a.md"), { button: "right" });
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

describe("離線也能打開全部筆記", () => {
  const toggle = () => page.getByRole("menuitemcheckbox", { name: "離線也能打開全部筆記" });

  test("is off at first: a note never opened does not open offline", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    await signIn(server, device);
    await userEvent.click(page.getByRole("button", { name: "更多" }));
    await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
    expect(server.batchReads()).toEqual([]);
  });

  test("turned on, every note is fetched at once, so a note never opened opens offline", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    await signIn(server, device);
    await userEvent.click(page.getByRole("button", { name: "更多" }));
    await userEvent.click(toggle());
    await expect
      .poll(() => server.batchReads().flat().toSorted())
      .toEqual(["a.md", "日記/b.md", "日記/散步.md"]);
    expect(server.reads()).toEqual([]);
    server.setOffline(true);
    await comeBack(server, device, "/n/日記/散步.md");
    await expect.poll(editorText).toBe("# 散步\n");
    await userEvent.click(page.getByRole("button", { name: "更多" }));
    await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
  });
});
