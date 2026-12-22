import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeKushiServer, type FakeKushiServer } from "../adapters/fake-kushi-server.ts";
import { type HandleMemory, inMemoryHandleMemory } from "../adapters/handle-memory.ts";
import { type SettingStore, withKushiServer } from "../adapters/kushi-server-source.ts";
import { localVaultSource } from "../adapters/local-vault-source.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import type { MemoryServerSeed } from "@kushi/core/sync/index.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { mouse } from "../editor/view/testing.ts";
import {
  addressOf,
  chooseInVaultMenu,
  loggingFetch,
  renderApp,
  showFileTreeIn,
  signInProgress,
  unmountApps,
} from "./testing.tsx";

/** The OPFS folders and IndexedDB caches the tests made, removed after each test. */
const folders: string[] = [];
const caches: string[] = [];

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("日記本", "工作", "日常"));

afterEach(async () => {
  unmountApps();
  const root = await navigator.storage.getDirectory();
  await Promise.all(
    folders.splice(0).map((name) => root.removeEntry(name, { recursive: true }).catch(() => {})),
  );
  await Promise.all(
    caches.splice(0).map(
      (name) =>
        new Promise((resolve) => {
          indexedDB.deleteDatabase(name).onsuccess = resolve;
        }),
    ),
  );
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

/**
 * A folder on this computer, in OPFS, holding one note named after it; its
 * name is the vault's, so it is made unique for the test.
 */
const folderOnComputer = async (name: string): Promise<FileSystemDirectoryHandle> => {
  folders.push(name);
  const folder = await (
    await navigator.storage.getDirectory()
  ).getDirectoryHandle(name, { create: true });
  const file = await folder.getFileHandle(`${name}的筆記.md`, { create: true });
  const writable = await file.createWritable();
  await writable.write(`# ${name}\n`);
  await writable.close();
  showFileTreeIn(name);
  return folder;
};

/**
 * One device: its settings, the folders it remembers, its local cache, and
 * the folders its folder picker gives, one each time it is opened.
 */
type Device = {
  readonly settings: SettingStore;
  readonly memory: HandleMemory;
  readonly cache: string;
  readonly toPick: FileSystemDirectoryHandle[];
};

const newDevice = (): Device => {
  const cache = `kushi-cache-test-${crypto.randomUUID()}`;
  caches.push(cache);
  return { settings: memorySettings(), memory: inMemoryHandleMemory(), cache, toPick: [] };
};

/** One visit to the app on `device`: local mode on OPFS, and remote mode on `server`. */
const visit = (
  server: FakeKushiServer,
  device: Device,
  options: {
    readonly callback?: string;
    readonly redirects?: string[];
    readonly requests?: string[];
  } = {},
): VaultSource =>
  withKushiServer(
    localVaultSource(
      {
        showDirectoryPicker: async () =>
          device.toPick.shift() ?? Promise.reject(new DOMException("cancelled", "AbortError")),
      },
      device.memory,
    ),
    {
      appOrigin: APP_ORIGIN,
      fetch:
        options.requests === undefined
          ? server.fetch
          : loggingFetch(server.fetch, options.requests),
      openVault: server.openVault,
      settings: device.settings,
      cache: device.cache,
      redirect: (url) => options.redirects?.push(url),
      callback: options.callback,
    },
  );

/** Signs in to `server` on `device` from the vault list, as a person would. */
const signIn = async (server: FakeKushiServer, device: Device) => {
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
  return renderApp("/", visit(server, device, { callback, redirects }), {
    clock: createManualClock(),
  });
};

/** Opens the app again on `device`, as a later visit would; `redirects` gets any sign-in. */
const comeBack = (server: FakeKushiServer, device: Device, redirects: string[] = []) => {
  unmountApps();
  return renderApp("/", visit(server, device, { redirects }), { clock: createManualClock() });
};

const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
/** The row of the vault list that opens the vault `name`. */
const vaultRow = (name: string) => page.getByRole("button", { name, exact: true });
/** ⋯ at the end of the vault list's row for `name`. */
const moreOn = (name: string) =>
  page.getByRole("listitem").filter({ hasText: name }).getByRole("button", { name: "更多" });
const vaultNames = () =>
  Array.from(document.querySelectorAll(".vault-list-name"), (name) => name.textContent);
const groupNames = () =>
  Array.from(
    document.querySelectorAll(".vault-list-heading > span:first-child"),
    (heading) => heading.textContent,
  );

const switchVault = async () => {
  await chooseInVaultMenu("切換筆記庫…");
};

const diary: Readonly<Record<string, MemoryServerSeed>> = {
  日記本: { files: { "a.md": "# 甲\n" } },
};

describe("the vault list", () => {
  test("lists two folders on this computer and a vault on the server, and switches between them without signing in again", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    const draft = `草稿-${crypto.randomUUID().slice(0, 4)}`;
    const notes = `素材-${crypto.randomUUID().slice(0, 4)}`;
    device.toPick.push(await folderOnComputer(draft), await folderOnComputer(notes));

    // The server's only vault, and nothing on this computer yet: it opens at once.
    await signIn(server, device);
    await expect.element(row("a.md")).toBeVisible();

    await switchVault();
    await userEvent.click(page.getByRole("button", { name: "開啟電腦上的目錄" }));
    await expect.element(row(`${draft}的筆記.md`)).toBeVisible();
    await switchVault();
    await userEvent.click(page.getByRole("button", { name: "開啟電腦上的目錄" }));
    await expect.element(row(`${notes}的筆記.md`)).toBeVisible();

    await switchVault();
    expect(groupNames()).toEqual(["這台電腦上的目錄", "kushi.test"]);
    expect(vaultNames()).toEqual([draft, notes, "日記本"]);
    await userEvent.click(vaultRow(draft));
    await expect.element(row(`${draft}的筆記.md`)).toBeVisible();

    const redirects: string[] = [];
    await comeBack(server, device, redirects);
    await expect.element(row(`${draft}的筆記.md`)).toBeVisible();
    await switchVault();
    await userEvent.click(vaultRow("日記本"));
    await expect.element(row("a.md")).toBeVisible();
    expect(redirects).toEqual([]);

    // The next visit comes back to the vault opened last, on the server.
    await comeBack(server, device, redirects);
    await expect.element(row("a.md")).toBeVisible();
    expect(redirects).toEqual([]);
  });

  test("switching to another vault on the server opens it, its notes and not the last one's", async () => {
    const server = fakeKushiServer({
      vaults: { 工作: { files: { "會議.md": "" } }, 日常: { files: { "散步.md": "" } } },
    });
    const device = newDevice();
    const { router } = await signIn(server, device);
    await userEvent.click(vaultRow("工作"));
    await expect.element(row("會議.md")).toBeVisible();
    await userEvent.click(row("會議.md"));
    await expect.poll(() => addressOf(router)).toBe("/n/會議.md");

    await switchVault();
    expect(addressOf(router)).toBe("/");
    await userEvent.click(vaultRow("日常"));
    await expect.element(row("散步.md")).toBeVisible();
    expect(row("會議.md").query()).toBeNull();
  });

  test("each row says how this device keeps the vault, and 離線存取… on its ⋯ sets it", async () => {
    const server = fakeKushiServer({
      vaults: {
        工作: { files: { "a.md": "# 甲\n" } },
        日常: { files: { "b.md": "# 乙\n", "散步.md": "# 散步\n" } },
      },
    });
    const device = newDevice();
    const draft = `草稿-${crypto.randomUUID().slice(0, 4)}`;
    device.toPick.push(await folderOnComputer(draft));
    await signIn(server, device);
    await userEvent.click(page.getByRole("button", { name: "開啟電腦上的目錄" }));
    await expect.element(row(`${draft}的筆記.md`)).toBeVisible();
    await switchVault();

    await expect.element(vaultRow(draft)).toHaveAccessibleDescription("本機模式");
    await expect.element(vaultRow("工作")).toHaveAccessibleDescription("只存打開過的筆記");
    await expect.element(vaultRow("日常")).toHaveAccessibleDescription("只存打開過的筆記");

    await userEvent.click(moreOn("日常"));
    await userEvent.click(page.getByRole("menuitem", { name: "離線存取…" }));
    const dialog = page.getByRole("dialog", { name: "在這台裝置上，「日常」要存多少？" });
    await expect.element(dialog).toBeVisible();
    await userEvent.click(page.getByRole("radio", { name: /^在這個瀏覽器存下全部筆記/ }));
    await userEvent.click(page.getByRole("button", { name: "套用" }));
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(vaultRow("日常")).toHaveAccessibleDescription("瀏覽器裡存全部筆記");
    await expect.element(vaultRow("工作")).toHaveAccessibleDescription("只存打開過的筆記");

    // Opened, the vault keeps every note, as set.
    await userEvent.click(vaultRow("日常"));
    await expect.poll(() => server.batchReads().flat().toSorted()).toEqual(["b.md", "散步.md"]);
  });

  test("⋯ on a row opens the vault too", async () => {
    const server = fakeKushiServer({
      vaults: { 工作: { files: { "會議.md": "" } }, 日常: { files: { "散步.md": "" } } },
    });
    await signIn(server, newDevice());
    await userEvent.click(moreOn("日常"));
    await userEvent.click(page.getByRole("menuitem", { name: "打開" }));
    await expect.element(row("散步.md")).toBeVisible();
  });

  test("with a folder on this computer, signing in lists the server's only vault rather than opening it", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const device = newDevice();
    const draft = `草稿-${crypto.randomUUID().slice(0, 4)}`;
    device.toPick.push(await folderOnComputer(draft));
    const redirects: string[] = [];
    const requests: string[] = [];
    await renderApp("/", visit(server, device, { redirects, requests }));
    await userEvent.click(page.getByRole("button", { name: "開啟電腦上的目錄" }));
    await expect.element(row(`${draft}的筆記.md`)).toBeVisible();
    await switchVault();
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
    await renderApp("/", visit(server, device, { callback }));
    await expect.element(vaultRow("日記本")).toBeVisible();
    expect(vaultNames()).toEqual([draft, "日記本"]);
  });

  test("signed in, 在伺服器建立筆記庫… takes the place of 連到 Kushi 伺服器", async () => {
    const server = fakeKushiServer({ vaults: {} });
    await signIn(server, newDevice());
    await expect.element(page.getByText("kushi.test 上還沒有筆記庫。")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "在伺服器建立筆記庫…" })).toBeVisible();
    expect(page.getByRole("button", { name: "連到 Kushi 伺服器" }).query()).toBeNull();
  });
});

describe("切換筆記庫…", () => {
  test("writes the open note's changes before showing the list", async () => {
    const first = createMemoryVault({ name: "日記本", files: { "a.md": "# 甲\n" } });
    const clock = createManualClock();
    await renderApp("/n/a.md", fakeVaultSource({ start: { _tag: "Ready", vault: first } }), {
      clock,
    });
    await expect.poll(() => document.querySelector(".kushi-editor-text")).not.toBeNull();
    const editor =
      document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(() => editor.textContent).toContain("新甲");

    // Typing faded the top bar out; moving the mouse brings it back.
    await mouse.move(200, 25);
    await mouse.move(210, 15);
    await chooseInVaultMenu("切換筆記庫…");

    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
    expect(first.textOf("a.md")).toBe("# 新甲\n");
  });
});
