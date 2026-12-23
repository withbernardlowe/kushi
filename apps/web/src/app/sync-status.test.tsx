import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeKushiServer, type FakeKushiServer } from "../adapters/fake-kushi-server.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { type SettingStore, withKushiServer } from "../adapters/kushi-server-source.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createSampleVault, SAMPLE_NOTE_PATH } from "@kushi/core/core/vault/sample-vault.ts";
import type { MemoryServerSeed } from "@kushi/core/sync/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { mouse } from "../editor/view/testing.ts";
import { loggingFetch, renderApp, showOnPhone, signInProgress, unmountApps } from "./testing.tsx";

/** The IndexedDB databases the tests made, deleted after each test. */
const caches: string[] = [];

const deleteCache = (name: string) =>
  new Promise((resolve) => {
    indexedDB.deleteDatabase(name).onsuccess = resolve;
  });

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

/** Signs in to `server` on a new device and opens the app at `path`. */
const signIn = async (server: FakeKushiServer, path = "/") => {
  const device = newDevice();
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
  await renderApp(path, visit(server, device, { callback }), { clock });
  return { clock };
};

const goOffline = (server: FakeKushiServer) => {
  server.setOffline(true);
  window.dispatchEvent(new Event("offline"));
};

const goOnline = (server: FakeKushiServer) => {
  server.setOffline(false);
  window.dispatchEvent(new Event("online"));
};

const diary: Readonly<Record<string, MemoryServerSeed>> = {
  日記本: { files: { "a.md": "# 甲\n" } },
};

const textOn = async (server: FakeKushiServer, path: string) => {
  const read = await server.vault("日記本").read(notePath(path));
  if (read._tag === "Err") return undefined;
  const text = decodeUtf8(read.value.content);
  return text._tag === "Ok" ? text.value : undefined;
};

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

/** The sync status on the top bar, as its text reads. */
const statusText = () => document.querySelector(".sync-status")?.textContent ?? undefined;
const status = () =>
  document.querySelector<HTMLElement>(".sync-status") ?? panic("no sync status on screen");

/** What the details the status opens say. */
const detailsText = () => document.querySelector(".sync-details")?.textContent ?? "";

const detailsOpen = () => document.querySelector(".sync-details")?.matches(":popover-open");

/** How opaque `element` looks: its own opacity times every ancestor's. */
const shownOpacity = (element: HTMLElement) => () => {
  let opacity = 1;
  for (let at: HTMLElement | null = element; at !== null; at = at.parentElement) {
    opacity *= Number(getComputedStyle(at).opacity);
  }
  return opacity;
};

/** Types at the start of the open note, offline or not. */
const typeAtStart = async (text: string) => {
  await userEvent.click(editor());
  await userEvent.keyboard(`{ControlOrMeta>}{Home}{/ControlOrMeta}${text}`);
};

describe("the sync status on the top bar", () => {
  test("says 已同步 on a server, 離線 · 1 筆待送 after an edit offline, and 已同步 once it is sent", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { clock } = await signIn(server, "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    await expect.poll(statusText).toBe("已同步");

    goOffline(server);
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(statusText).toBe("離線 · 1 筆待送");

    goOnline(server);
    await expect.poll(() => textOn(server, "a.md")).toBe("# 新甲\n");
    await expect.poll(statusText).toBe("已同步");
  });

  test("opened, tells the last sync, the server and what waits, and that renaming waits offline", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { clock } = await signIn(server, "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    await expect.poll(statusText).toBe("已同步");

    await userEvent.click(page.getByRole("button", { name: "已同步" }));
    const details = page.getByRole("dialog", { name: "同步狀態" });
    await expect.element(details).toBeVisible();
    await expect.poll(detailsText).toContain("「日記本」已同步");
    await expect.poll(detailsText).toContain("上次同步剛剛");
    await expect.poll(detailsText).toContain("伺服器kushi.test");
    await userEvent.keyboard("{Escape}");
    await expect.poll(detailsOpen).toBe(false);

    goOffline(server);
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(statusText).toBe("離線 · 1 筆待送");
    await userEvent.click(status());
    await expect.poll(detailsText).toContain("離線中");
    await expect.poll(detailsText).toContain("1 筆修改還沒送出，恢復連線後自動送出。");
    await expect.poll(detailsText).toContain("離線時無法改名。");
  });

  test("fades with the top bar while immersed when synced, and stays offline", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { clock } = await signIn(server, "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    await expect.poll(statusText).toBe("已同步");

    await typeAtStart("新");
    await expect.poll(shownOpacity(status())).toBe(0);
    clock.advance(1000);
    await expect.poll(() => textOn(server, "a.md")).toBe("# 新甲\n");

    await mouse.move(200, 300);
    await mouse.move(210, 310);
    await expect.poll(shownOpacity(status())).toBe(1);

    goOffline(server);
    await typeAtStart("又");
    clock.advance(1000);
    await expect.poll(statusText).toBe("離線 · 1 筆待送");
    // Typing immersed: the rest of the top bar has gone, the status has not.
    const noteMenu =
      document.querySelector<HTMLElement>(".top-bar > .top-bar-button") ?? panic("no ⋯ on screen");
    await expect.poll(shownOpacity(noteMenu)).toBe(0);
    expect(shownOpacity(status())()).toBe(1);
  });

  test("is not shown for a folder on this computer", async () => {
    await renderApp(
      `/n/${SAMPLE_NOTE_PATH}`,
      fakeVaultSource({ start: { _tag: "Ready", vault: createSampleVault() } }),
    );
    await expect.element(page.getByRole("button", { name: "這篇筆記的選單" })).toBeVisible();
    expect(document.querySelector(".sync-status")).toBeNull();
  });
});

describe("in the phone layout", () => {
  const phoneStatus = () => page.getByRole("banner").getByRole("button", { name: /同步|離線/ });

  test("the list page has only a dot while synced, which a screen reader hears in words", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server);
    await showOnPhone();
    await expect.element(phoneStatus()).toHaveAccessibleName("已同步");
    expect(phoneStatus().element().getBoundingClientRect().width).toBeLessThan(48);
    await userEvent.click(phoneStatus());
    await expect.element(page.getByRole("dialog", { name: "同步狀態" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    goOffline(server);
    await expect.element(phoneStatus()).toHaveAccessibleName("離線");
    expect(phoneStatus().element().getBoundingClientRect().width).toBeGreaterThan(48);
  });

  test("a note's page has none while synced, and has it offline", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, "/n/a.md");
    await expect.element(phoneStatus()).toHaveAccessibleName("已同步");
    const heading = page.getByRole("heading", { level: 1, name: "a", exact: true });
    await expect.element(heading).toBeVisible();
    await showOnPhone();
    await expect.element(phoneStatus()).not.toBeInTheDocument();
    goOffline(server);
    await expect.element(phoneStatus()).toHaveAccessibleName("離線");
    await expect.element(heading).toBeVisible();
    goOnline(server);
    await expect.element(phoneStatus()).not.toBeInTheDocument();
  });
});
