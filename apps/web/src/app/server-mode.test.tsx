import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeKushiServer, type FakeKushiServer } from "../adapters/fake-kushi-server.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { type SettingStore, withKushiServer } from "../adapters/kushi-server-source.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import type { MemoryServerSeed } from "@kushi/core/sync/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  loggingFetch,
  renderApp,
  showFileTreeIn,
  signInProgress,
  unmountApps,
} from "./testing.tsx";
import { storedIn, storedTask, tasksFileText, taskTitles } from "./tasks/testing.ts";

/**
 * Each device's local cache, an IndexedDB database of its own, by the
 * device's settings: every fake server is at the same address with the
 * same vault IDs, so devices sharing a cache would see each other's.
 */
const caches = new Map<SettingStore, string>();
const cacheOf = (settings: SettingStore): string => {
  const known = caches.get(settings);
  if (known !== undefined) return known;
  const name = `kushi-cache-test-${crypto.randomUUID()}`;
  caches.set(settings, name);
  return name;
};

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("日記本", "工作", "筆記庫", "我的筆記"));

afterEach(async () => {
  unmountApps();
  const names = [...caches.values()];
  caches.clear();
  await Promise.all(
    names.map(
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

/** One visit to the app: a fresh source over the same server and the same settings. */
const visit = (
  server: FakeKushiServer,
  settings: SettingStore,
  options: {
    readonly callback?: string;
    readonly redirects?: string[];
    readonly requests?: string[];
    readonly now?: () => number;
    readonly reconnectWait?: (attempt: number) => Promise<void>;
  } = {},
): VaultSource =>
  withKushiServer(fakeVaultSource({}), {
    appOrigin: APP_ORIGIN,
    fetch:
      options.requests === undefined ? server.fetch : loggingFetch(server.fetch, options.requests),
    openVault: server.openVault,
    settings,
    cache: cacheOf(settings),
    redirect: (url) => options.redirects?.push(url),
    callback: options.callback,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.reconnectWait === undefined ? {} : { reconnectWait: options.reconnectWait }),
  });

const tree = () => page.getByRole("navigation", { name: "目錄樹" });
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

/** Fills in the server's address on the vault list and signs in. */
const askToSignIn = async (address: string, source: VaultSource) => {
  await renderApp("/", source);
  await userEvent.click(page.getByRole("button", { name: "連到 Kushi 伺服器" }));
  await userEvent.fill(page.getByRole("textbox", { name: "伺服器網址" }), address);
  // Enter in the address field, not a click on 登入: in Firefox under Playwright the
  // click's mousedown is sometimes lost after a fill, so the form never submits (#174).
  await userEvent.keyboard("{Enter}");
};

/**
 * Signs in to `server` as a person would: the vault list, the server's
 * address, the server's sign-in page approved, back to the app.
 */
const signIn = async (
  server: FakeKushiServer,
  settings = memorySettings(),
  path = "/",
  options: { readonly reconnectWait?: (attempt: number) => Promise<void> } = {},
) => {
  const redirects: string[] = [];
  const requests: string[] = [];
  await askToSignIn(server.origin, visit(server, settings, { redirects, requests }));
  await expect
    .poll(() => signInProgress(redirects, requests))
    .toEqual(expect.objectContaining({ redirects: 1 }));
  const callback = server.approve(redirects[0] ?? "");
  unmountApps();
  const clock = createManualClock();
  const app = await renderApp(path, visit(server, settings, { callback, ...options }), { clock });
  return { ...app, clock, settings };
};

const diary: Readonly<Record<string, MemoryServerSeed>> = {
  日記本: {
    files: { "a.md": "# 甲\n", "日記/散步.md": "# 散步\n", "日記/b.md": "# 乙\n" },
  },
};

/** Writes `text` to the note at `path` on the server, as another device would. */
const writeOnOtherDevice = async (
  server: FakeKushiServer,
  path: string,
  text: string,
  name = "日記本",
) => {
  const vault = server.vault(name);
  const read = await vault.read(notePath(path));
  const version = read._tag === "Ok" ? read.value.version : panic(`no ${path} on the server`);
  const written = await vault.write(notePath(path), encodeUtf8(text), version);
  if (written._tag === "Err") panic("the write failed", written.error);
};

/** A wait before connecting again that the test ends when it chooses. */
const heldWait = () => {
  const waiting: (() => void)[] = [];
  return {
    wait: () => new Promise<void>((resolve) => waiting.push(resolve)),
    waiting: () => waiting.length,
    release: () => waiting.splice(0).forEach((resolve) => resolve()),
  };
};

const textOn = async (server: FakeKushiServer, vault: string, path: string) => {
  const read = await server.vault(vault).read(notePath(path));
  if (read._tag === "Err") return undefined;
  const text = decodeUtf8(read.value.content);
  return text._tag === "Ok" ? text.value : undefined;
};

describe("signing in to a Kushi server", () => {
  test("after signing in, the vault's file tree shows, with no note downloaded", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server);
    await expect.element(tree()).toBeVisible();
    await expect.element(row("a")).toBeVisible();
    await expect.element(row("日記")).toBeVisible();
    expect(server.reads()).toEqual([]);
  });

  test("tasks are kept in the vault on the server, and one added on another device shows", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { clock } = await signIn(server, memorySettings(), "/tasks");
    await userEvent.click(page.getByRole("textbox", { name: "新增任務" }));
    expect(await textOn(server, "日記本", ".kushi/tasks.json")).toBeUndefined();
    await userEvent.keyboard("訂旅館{Enter}");
    clock.advance(1000);
    await expect.poll(() => textOn(server, "日記本", ".kushi/tasks.json")).toContain("訂旅館");
    const { tasks, ...rest } = storedIn(await textOn(server, "日記本", ".kushi/tasks.json"));
    await writeOnOtherDevice(
      server,
      ".kushi/tasks.json",
      tasksFileText([...tasks, storedTask("買票", {}, "2026-12-01T09:00:00.000Z")], rest),
    );
    await expect.poll(taskTitles).toEqual(["訂旅館", "買票"]);
    // The next change goes on from there.
    await userEvent.keyboard("打包{Enter}");
    clock.advance(1000);
    await expect
      .poll(async () => storedIn(await textOn(server, "日記本", ".kushi/tasks.json")).tasks)
      .toHaveLength(3);
  });

  test("starting twice at once on coming back from signing in, as StrictMode does, signs in both times", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const redirects: string[] = [];
    const requests: string[] = [];
    const settings = memorySettings();
    await askToSignIn(server.origin, visit(server, settings, { redirects, requests }));
    await expect
      .poll(() => signInProgress(redirects, requests))
      .toEqual(expect.objectContaining({ redirects: 1 }));
    const source = visit(server, settings, { callback: server.approve(redirects[0] ?? "") });
    const starts = await Promise.all([source.start(), source.start()]);
    expect(starts.map((start) => start._tag)).toEqual(["Ready", "Ready"]);
  });

  test("the next visit comes back to the same vault without signing in again", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { settings } = await signIn(server);
    unmountApps();
    await renderApp("/", visit(server, settings));
    await expect.element(row("a")).toBeVisible();
  });

  test("with several vaults on the server, the person picks one", async () => {
    const server = fakeKushiServer({
      vaults: { 日記本: { files: { "a.md": "" } }, 工作: { files: { "會議.md": "" } } },
    });
    await signIn(server);
    await userEvent.click(page.getByRole("button", { name: "工作" }));
    await expect.element(row("會議")).toBeVisible();
  });

  test("with no vault on the server yet, the person creates one", async () => {
    const server = fakeKushiServer({ vaults: {} });
    await signIn(server);
    await userEvent.click(page.getByRole("button", { name: "在伺服器建立筆記庫…" }));
    await userEvent.fill(page.getByRole("textbox", { name: "筆記庫名稱" }), "我的筆記");
    await userEvent.click(page.getByRole("button", { name: "建立筆記庫" }));
    // An empty vault: its name stands where a note's would.
    await expect.poll(() => document.querySelector(".breadcrumb")?.textContent).toBe("我的筆記");
    expect((await server.vault("我的筆記").list())._tag).toBe("Ok");
  });

  test("a server that is too old says to update it, before sending the browser anywhere", async () => {
    const server = fakeKushiServer({ vaults: diary, apiVersion: -1 });
    const redirects: string[] = [];
    await askToSignIn(server.origin, visit(server, memorySettings(), { redirects }));
    await expect.element(page.getByText(/^請更新你的 Kushi 伺服器/)).toBeVisible();
    expect(redirects).toEqual([]);
  });

  test("a server that became too old since the last visit says to update it", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { settings } = await signIn(server);
    unmountApps();
    const older = { ...server, fetch: fakeKushiServer({ vaults: {}, apiVersion: -1 }).fetch };
    await renderApp("/", visit(older, settings));
    await expect.element(page.getByText(/^請更新你的 Kushi 伺服器/)).toBeVisible();
  });
});

describe("staying signed in", () => {
  test("an access token that has expired is refreshed before the next request", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { settings } = await signIn(server);
    unmountApps();
    const twoHoursOn = Date.now() + 2 * 60 * 60 * 1000;
    server.expireAccessTokens();
    await renderApp("/n/a.md", visit(server, settings, { now: () => twoHoursOn }));
    await expect.poll(editorText).toBe("# 甲\n");
  });

  test("access taken back on the server asks to sign in again", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { settings } = await signIn(server);
    unmountApps();
    server.revokeAll();
    const redirects: string[] = [];
    const requests: string[] = [];
    await renderApp("/", visit(server, settings, { redirects, requests }));
    await expect.element(page.getByText(/請重新登入/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "登入" }));
    await expect
      .poll(() => signInProgress(redirects, requests))
      .toEqual(expect.objectContaining({ redirects: 1 }));
  });
});

describe("a vault on a Kushi server", () => {
  test("downloads a note only when it is opened", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server);
    await userEvent.click(row("a"));
    await expect.poll(editorText).toBe("# 甲\n");
    // Strict mode opens the note twice, so it may be read twice: only which notes counts.
    expect([...new Set(server.reads())]).toEqual(["a.md"]);
  });

  test("writes an edit back to the server after typing stops", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { clock } = await signIn(server, memorySettings(), "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(editorText).toBe("# 新甲\n");
    clock.advance(1000);
    await expect.poll(() => textOn(server, "日記本", "a.md")).toBe("# 新甲\n");
  });

  test("a note changed on another device while this one has an edit not yet written keeps both", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const { clock } = await signIn(server, memorySettings(), "/n/日記/散步.md");
    await expect.poll(editorText).toBe("# 散步\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(editorText).toBe("# 新散步\n");
    await writeOnOtherDevice(server, "日記/散步.md", "# 散步\n在手機寫的\n");
    clock.advance(1000);
    const copy = "日記/散步（Kushi 衝突 12-10 09.05）.md";
    await expect.poll(() => textOn(server, "日記本", copy)).toBe("# 新散步\n");
    expect(await textOn(server, "日記本", "日記/散步.md")).toBe("# 散步\n在手機寫的\n");
    await expect.poll(editorText).toBe("# 散步\n在手機寫的\n");
  });
});

describe("renaming on a Kushi server", () => {
  const linked: Readonly<Record<string, MemoryServerSeed>> = {
    筆記庫: {
      files: {
        "想法.md": "# 想法\n",
        "a.md": "見 [[想法]]\n",
        "日記/b.md": "[說明](../想法.md)\n",
      },
    },
  };

  /** Starts renaming the row named `name` from its menu (右鍵選單). */
  const renameFromMenu = async (name: string) => {
    await userEvent.click(row(name), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
  };

  /** Every path in the vault on the server. */
  const pathsOn = async (server: FakeKushiServer) => {
    const listed = await server.vault("筆記庫").list();
    return listed._tag === "Ok" ? listed.value.entries.map((entry) => entry.path) : [];
  };

  test("the server rewrites the links in the other notes, none of them downloaded", async () => {
    const server = fakeKushiServer({ vaults: linked });
    await signIn(server);
    await renameFromMenu("想法");
    await userEvent.keyboard("靈感{Enter}");
    await expect.poll(() => textOn(server, "筆記庫", "a.md")).toBe("見 [[靈感]]\n");
    expect(await textOn(server, "筆記庫", "日記/b.md")).toBe("[說明](../靈感.md)\n");
    await expect.element(row("靈感")).toBeVisible();
    expect(server.reads()).toEqual([]);
  });

  test("a note open while what it links to is renamed keeps its modification time, having had no edit of its own", async () => {
    const server = fakeKushiServer({ vaults: linked });
    const timeOf = async (path: string) => {
      const listed = await server.vault("筆記庫").list();
      const entry =
        listed._tag === "Ok" ? listed.value.entries.find((each) => each.path === path) : undefined;
      return entry?.kind === "file" ? entry.modifiedAt : panic(`no ${path} on the server`);
    };
    const { clock } = await signIn(server, memorySettings(), "/n/a.md");
    await expect.poll(editorText).toBe("見 [[想法]]\n");
    const before = await timeOf("a.md");

    await renameFromMenu("想法");
    await userEvent.keyboard("靈感{Enter}");
    await expect.poll(editorText).toBe("見 [[靈感]]\n");
    // A rename first waits for every save, so the one of the first rename's rewrite is done.
    await expect.element(row("靈感")).toBeVisible();
    await renameFromMenu("靈感");
    await userEvent.keyboard("點子{Enter}");
    await expect.poll(editorText).toBe("見 [[點子]]\n");
    expect(await timeOf("a.md")).toBe(before);

    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}新");
    clock.advance(1000);
    await expect.poll(() => textOn(server, "筆記庫", "a.md")).toBe("見 [[點子]]\n新");
    expect(await timeOf("a.md")).toBeGreaterThan(before ?? panic("no time"));
    expect((await pathsOn(server)).filter((path) => path.includes("衝突"))).toEqual([]);
  });

  test("an open note whose links a rename changes keeps its place in the note list", async () => {
    const server = fakeKushiServer({
      vaults: { 清單: { files: { "想法.md": "", "b.md": "# 乙\n", "c.md": "# 丙\n" } } },
    });
    await signIn(server, memorySettings(), "/n/想法.md");
    const names = () =>
      Array.from(document.querySelectorAll(".note-list-name"), (name) => name.textContent);
    await expect.poll(names).toHaveLength(3);
    // A note that links to itself, so renaming it from its own menu rewrites it in the editor.
    await writeOnOtherDevice(server, "想法.md", "見 [[想法]]\n", "清單");
    await expect.poll(names).toEqual(["想法", "b", "c"]);
    await expect.poll(editorText).toBe("見 [[想法]]\n");
    await writeOnOtherDevice(server, "b.md", "# 乙二\n", "清單");
    await expect.poll(names).toEqual(["b", "想法", "c"]);

    await userEvent.click(page.getByRole("button", { name: "這篇筆記的選單" }));
    await userEvent.click(page.getByRole("menuitem", { name: "改名", exact: true }));
    await expect.element(page.getByRole("textbox", { name: "筆記名稱" })).toHaveFocus();
    await userEvent.keyboard("靈感{Enter}");
    await expect.poll(editorText).toBe("見 [[靈感]]\n");
    await expect.poll(names).toEqual(["b", "靈感", "c"]);
    // Another note opens only once the one left is saved.
    await userEvent.click(page.getByRole("link", { name: /^c / }));
    await expect.poll(editorText).toBe("# 丙\n");
    expect(names()).toEqual(["b", "靈感", "c"]);
  });

  test("an edit not yet sent, to a note another device's rename rewrote, is sent with the rewrite, not kept twice", async () => {
    const server = fakeKushiServer({ vaults: linked });
    const { clock } = await signIn(server, memorySettings(), "/n/a.md");
    await expect.poll(editorText).toBe("見 [[想法]]\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}新");
    await server
      .vault("筆記庫")
      .move(notePath("想法.md"), notePath("靈感.md"), { links: "rewrite" });
    clock.advance(1000);
    await expect.poll(() => textOn(server, "筆記庫", "a.md")).toBe("見 [[靈感]]\n新");
    expect((await pathsOn(server)).filter((path) => path.includes("衝突"))).toEqual([]);
  });

  test("an edit not yet sent, to a note open while renaming here, is saved with the rewrite, not kept twice", async () => {
    const server = fakeKushiServer({ vaults: linked });
    const { clock } = await signIn(server, memorySettings(), "/n/a.md");
    await expect.poll(editorText).toBe("見 [[想法]]\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}新");
    await renameFromMenu("想法");
    await userEvent.keyboard("靈感{Enter}");
    await expect.poll(editorText).toBe("見 [[靈感]]\n新");
    editor().focus();
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}字");
    clock.advance(1000);
    await expect.poll(() => textOn(server, "筆記庫", "a.md")).toBe("見 [[靈感]]\n新字");
    expect((await pathsOn(server)).filter((path) => path.includes("衝突"))).toEqual([]);
  });
});

describe("changes another device makes (即時推送)", () => {
  test("a note another device creates shows in the file tree without reloading", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server);
    await expect.element(row("a")).toBeVisible();

    await server.vault("日記本").create(notePath("手機上寫的.md"), encodeUtf8("# 手機\n"));

    await expect.element(row("手機上寫的")).toBeVisible();
  });

  test("a note another device writes goes to the top of the note list", async () => {
    const server = fakeKushiServer({
      vaults: { 清單: { files: { "a.md": "# 甲\n", "b.md": "# 乙\n" } } },
    });
    await signIn(server);
    const names = () =>
      Array.from(document.querySelectorAll(".note-list-name"), (name) => name.textContent);
    await expect.poll(names).toHaveLength(2);

    // Listed by name while their times are the same: b goes first, so each write changes the order.
    await writeOnOtherDevice(server, "b.md", "# 乙\n在手機寫的\n", "清單");
    await expect.poll(names).toEqual(["b", "a"]);
    await writeOnOtherDevice(server, "a.md", "# 甲\n在手機寫的\n", "清單");
    await expect.poll(names).toEqual(["a", "b"]);
  });

  test("the open note shows what another device wrote", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server, memorySettings(), "/n/a.md");
    await expect.poll(editorText).toBe("# 甲\n");

    await writeOnOtherDevice(server, "a.md", "# 甲\n在手機寫的\n");

    await expect.poll(editorText).toBe("# 甲\n在手機寫的\n");
  });

  test("after the connection drops, what changed meanwhile shows once it is back", async () => {
    const server = fakeKushiServer({ vaults: diary });
    const reconnect = heldWait();
    await signIn(server, memorySettings(), "/", { reconnectWait: reconnect.wait });
    await expect.element(row("a")).toBeVisible();
    await expect.poll(() => server.vault("日記本").subscribers()).toBe(1);

    server.vault("日記本").dropConnections();
    await server.vault("日記本").create(notePath("斷線時寫的.md"), encodeUtf8(""));
    await expect.poll(reconnect.waiting).toBe(1);
    reconnect.release();

    await expect.element(row("斷線時寫的")).toBeVisible();
  });
});

describe("creating an integration key from the file tree", () => {
  /** The address the menu item opened in a new tab. */
  const openedFrom = async (name: string, item: RegExp) => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await userEvent.click(row(name), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: item }));
    expect(open).toHaveBeenCalledOnce();
    const [url, target, features] = open.mock.calls[0] ?? [];
    open.mockRestore();
    expect(target).toBe("_blank");
    expect(features).toBe("noopener,noreferrer");
    return new URL(String(url));
  };

  test("a file's menu opens the account page with the key's vault and file filled in", async () => {
    const server = fakeKushiServer({ vaults: diary });
    // Opening the note reveals its row, whether 日記 was left open or not.
    await signIn(server, memorySettings(), "/n/日記/b.md");
    await expect.element(row("b")).toBeVisible();

    const url = await openedFrom("b", /^為這個檔案建立整合金鑰…$/);

    expect(url.origin).toBe(server.origin);
    expect(url.pathname).toBe("/account");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      vault: "vault-1",
      reach: "file",
      path: "日記/b.md",
    });
  });

  test("a folder's menu opens the account page with the folder filled in", async () => {
    const server = fakeKushiServer({ vaults: diary });
    await signIn(server);
    await expect.element(row("日記")).toBeVisible();

    const url = await openedFrom("日記", /^為這個目錄建立整合金鑰…$/);

    expect(Object.fromEntries(url.searchParams)).toEqual({
      vault: "vault-1",
      reach: "folder",
      path: "日記",
    });
  });

  test("a vault in a folder on this computer has no such item", async () => {
    const vault = createMemoryVault({ name: "筆記庫", files: { "a.md": "# 甲\n" } });
    await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault } }));
    await userEvent.click(row("a"), { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: /搬移到/ })).toBeVisible();
    expect(page.getByRole("menuitem", { name: /整合金鑰/ }).query()).toBeNull();
  });
});
