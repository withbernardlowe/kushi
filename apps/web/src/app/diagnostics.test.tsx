import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { indexedDbDiagnosticStore } from "../adapters/diagnostic-store.ts";
import { createDiagnostics, type Diagnostics } from "../adapters/diagnostics.ts";
import {
  FAKE_PATH_KEY,
  fakeKushiServer,
  type FakeKushiServer,
} from "../adapters/fake-kushi-server.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import {
  type KushiServerOptions,
  type SettingStore,
  withKushiServer,
} from "../adapters/kushi-server-source.ts";
import { indexedDbLocalCopyMemory } from "../adapters/local-copy-memory.ts";
import { offlineAccessSetting } from "../adapters/offline-access.ts";
import { sha256Hex } from "../adapters/sha256.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  fileAt,
  OPERATION_HEADER,
  pathToken,
  REQUEST_HEADER,
} from "@kushi/core/sync/diagnostics/index.ts";
import type { HttpInit } from "@kushi/core/sync/http-server-vault.ts";
import {
  chooseInVaultMenu,
  openCommandPalette,
  paletteRows,
  renderApp,
  unmountApps,
} from "./testing.tsx";

const APP_ORIGIN = "https://app.kushi.test";
const NAME = "獨特的檔名";
const CONTENT = "獨特的內容";

afterEach(() => {
  unmountApps();
  vi.restoreAllMocks();
});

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

type Asked = { readonly url: string; readonly init: HttpInit };

/** The server source's options; without `openVault`, vaults open over HTTP. */
type SourceOptions = Partial<Omit<KushiServerOptions, "openVault">> & {
  readonly openVault?: KushiServerOptions["openVault"] | undefined;
};

/** A device, whose tabs share its settings and storage. */
const newDevice = (server: FakeKushiServer) => {
  const settings = memorySettings();
  const id = crypto.randomUUID();
  const databases = { cache: `cache-${id}`, database: `diagnostics-${id}` };
  onTestFinished(() => {
    unmountApps();
    for (const name of Object.values(databases)) indexedDB.deleteDatabase(name);
  });
  /** Every request made, by any tab. */
  const asked: Asked[] = [];
  const fetch: typeof server.fetch = (url, init) => {
    asked.push({ url, init });
    return server.fetch(url, init);
  };
  /** All that is kept to stay on this device. */
  const keptHere = () =>
    indexedDbDiagnosticStore({ database: databases.database }).events.read(undefined, 1_000);
  /** A tab, or a visit after a reload. */
  const tab = () => {
    const clock = createManualClock(new Date());
    const now = () => clock.now().getTime();
    const diagnostics = createDiagnostics({
      environment: "preview",
      commit: "0123456789abcdef0123456789abcdef01234567",
      fetch,
      settings,
      store: indexedDbDiagnosticStore({ database: databases.database, now }),
      now,
      after: clock.after,
      lock: `diagnostics-${id}`,
    });
    onTestFinished(diagnostics.start());
    return { diagnostics, clock };
  };
  const source = (
    diagnostics: Diagnostics,
    callback?: string,
    redirects: string[] = [],
    options: SourceOptions = {},
  ) => {
    const { openVault, ...others } = { openVault: server.openVault, ...options };
    return withKushiServer(fakeVaultSource({}), {
      appOrigin: APP_ORIGIN,
      fetch,
      settings,
      cache: databases.cache,
      redirect: (url) => redirects.push(url),
      callback,
      diagnostics,
      ...others,
      ...(openVault === undefined ? {} : { openVault }),
    });
  };
  /** Signs in, and opens the app on the server's one vault in a new tab. */
  const signIn = async (options: SourceOptions = {}) => {
    const opened = tab();
    const redirects: string[] = [];
    await source(opened.diagnostics, undefined, redirects).server?.signIn(server.origin);
    const callback = server.approve(redirects[0] ?? panic("never sent to sign in"));
    await show(opened.diagnostics, source(opened.diagnostics, callback, [], options));
    return opened;
  };
  /** Opens the app in another tab, signed in already. */
  const comeBack = async () => {
    const opened = tab();
    await show(opened.diagnostics, source(opened.diagnostics));
    return opened;
  };
  return { settings, asked, keptHere, tab, signIn, comeBack, lock: `diagnostics-${id}` };
};

const show = async (diagnostics: Diagnostics, vaultSource: VaultSource, path = "/") => {
  await renderApp(path, vaultSource, { diagnostics });
  await expect.poll(() => document.querySelector(".sidebar, aside, nav")).not.toBeNull();
};

const serverOf = (options: { readonly withoutDiagnostics?: boolean } = {}) =>
  fakeKushiServer({ vaults: { 筆記: { files: { [`${NAME}.md`]: CONTENT } } }, ...options });

/** An exception with this message, thrown at `line`. */
const thrown = (message: string, line = 12) =>
  Object.assign(new RangeError(message), {
    stack: `RangeError: ${message}\n    at open (https://app.kushi.test/assets/index-B1x2.js:${line}:3)`,
  });

const exceptionsOn = (server: FakeKushiServer) =>
  server.diagnostics().events.filter((event) => event._tag === "UncaughtException");

/** Has the browser say the page is hidden, for the rest of the test. */
const hidePage = () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("an exception nothing caught", () => {
  test("reaches the server the vault is on, with where it comes from and no message", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const { diagnostics } = await device.signIn();

    diagnostics.caught(thrown(`${NAME} ${CONTENT}`), "error");
    expect(await diagnostics.send()).toBe("sent");

    expect(exceptionsOn(server)).toMatchObject([
      {
        name: "RangeError",
        from: "error",
        stack: [{ source: "index-B1x2.js", line: 12, column: 3 }],
        times: 1,
        source: "app",
        environment: "preview",
        commit: "0123456789abcdef0123456789abcdef01234567",
        device: device.settings.read("kushi-device"),
        vault: "vault-1",
        online: true,
        visible: true,
      },
    ]);
    expect(server.diagnostics().bodies.join()).not.toMatch(/獨特/);
  });

  test("is caught from the window: errors and rejected promises", async () => {
    const server = serverOf();
    const { diagnostics, clock } = await newDevice(server).signIn();
    // Vitest listens to the window too, and would take these for the test's own,
    // so its listeners are told directly.
    const listening = vi.spyOn(window, "addEventListener");
    const stop = diagnostics.start();
    const listeners = new Map(listening.mock.calls.map(([type, listener]) => [type, listener]));
    stop();
    expect([...listeners.keys()]).toEqual(["error", "unhandledrejection", "online"]);
    const tell = (type: string, event: Event) => {
      const listener = listeners.get(type);
      if (typeof listener === "function") listener.call(window, event);
      clock.advance(1);
    };

    tell("error", new ErrorEvent("error", { error: thrown(NAME), message: NAME }));
    tell(
      "error",
      new ErrorEvent("error", {
        message: NAME,
        filename: "https://app.kushi.test/assets/chunk-9.js",
        lineno: 5,
        colno: 6,
      }),
    );
    const promise = Promise.resolve();
    tell(
      "unhandledrejection",
      new PromiseRejectionEvent("unhandledrejection", { promise, reason: thrown(NAME, 20) }),
    );
    await diagnostics.send();

    expect(exceptionsOn(server)).toMatchObject([
      { from: "error", name: "RangeError", stack: [{ line: 12 }] },
      {
        from: "error",
        name: "not-an-error",
        stack: [{ source: "chunk-9.js", line: 5, column: 6 }],
      },
      { from: "unhandledrejection", name: "RangeError", stack: [{ line: 20 }] },
    ]);
  });

  test("is caught from rendering, also when the router shows a page in its place", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = serverOf();
    const { diagnostics } = newDevice(server).tab();
    const broken = createMemoryVault({ name: "筆記", files: {} });
    const vaultSource = fakeVaultSource({ start: { _tag: "Ready", vault: broken } });
    const caught = vi.spyOn(diagnostics, "caught");
    // Read while the app renders.
    const failing = Object.defineProperty({ ...vaultSource }, "server", {
      get: () => panic(NAME),
    });
    await renderApp("/", failing, { diagnostics });

    await expect.poll(() => caught.mock.calls.length).toBeGreaterThan(0);
    expect(caught.mock.calls[0]?.[1]).toBe("react");
    expect(printed).toHaveBeenCalled();
  });
});

describe("when events are sent", () => {
  test("now and then, and at once when the page is hidden or the device is online again", async () => {
    const server = serverOf();
    const { diagnostics, clock } = await newDevice(server).signIn();
    await diagnostics.send();

    diagnostics.caught(thrown("一", 1), "error");
    expect(exceptionsOn(server)).toHaveLength(0);
    clock.advance(60_000);
    await expect.poll(() => exceptionsOn(server)).toHaveLength(1);

    server.setOffline(true);
    diagnostics.caught(thrown("二", 2), "error");
    expect(await diagnostics.send()).toBe("failed");
    server.setOffline(false);
    window.dispatchEvent(new Event("online"));
    await expect.poll(() => exceptionsOn(server)).toHaveLength(2);

    diagnostics.caught(thrown("三", 3), "error");
    diagnostics.caught(thrown("三", 3), "error");
    hidePage();
    // The one again, only counted so far, goes too.
    await expect.poll(() => exceptionsOn(server)).toHaveLength(4);
  });

  test("after a reload, when they could not be before", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const first = await device.signIn();
    server.setOffline(true);
    first.diagnostics.caught(thrown("一"), "error");
    await first.diagnostics.send();
    unmountApps();
    server.setOffline(false);

    const { diagnostics } = await device.comeBack();
    await diagnostics.send();
    expect(exceptionsOn(server)).toHaveLength(1);
    // The device is the same one.
    expect(new Set(server.diagnostics().events.map((event) => event.device)).size).toBe(1);
  });

  test("once, though two tabs send at the same time", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const one = await device.signIn();
    unmountApps();
    const other = await device.comeBack();
    for (let line = 1; line <= 30; line += 1) one.diagnostics.caught(thrown("一", line), "error");
    // Kept, as a second passes.
    one.clock.advance(1_000);

    await Promise.all([one.diagnostics.send(), other.diagnostics.send()]);
    await Promise.all([one.diagnostics.send(), other.diagnostics.send()]);
    await one.diagnostics.send();

    const ids = server.diagnostics().events.map(({ id }) => id);
    expect(exceptionsOn(server)).toHaveLength(30);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("never to an older server, which nobody hears about", async () => {
    const server = serverOf({ withoutDiagnostics: true });
    const { diagnostics } = await newDevice(server).signIn();
    diagnostics.caught(thrown("一"), "error");
    expect(await diagnostics.send()).toBe("unsupported");
    expect(server.diagnostics().asked).toBe(1);
    diagnostics.caught(thrown("二", 2), "error");
    await diagnostics.send();
    window.dispatchEvent(new Event("online"));
    await diagnostics.send();
    expect(server.diagnostics().asked).toBe(1);
    await expect.poll(() => document.body.textContent).toContain(NAME);
    expect(document.querySelector(".notice")).toBeNull();
  });
});

describe("paths and the vault's key", () => {
  test("leave as tokens; the key is kept, for this device offline too", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const { diagnostics } = await device.signIn();
    const path = notePath(`${NAME}.md`);
    const place = { server: server.origin, vault: "vault-1" };
    diagnostics.recorderFor(place).record({
      _tag: "ServerRequest",
      route: "files",
      durationMs: 1,
      path: fileAt(path),
    });
    await diagnostics.send();
    expect(server.diagnostics().events).toContainEqual(
      expect.objectContaining({
        path: { token: pathToken(FAKE_PATH_KEY, "file", path), extension: "md" },
      }),
    );
    expect(server.diagnostics().bodies.join()).not.toMatch(/獨特/);

    server.setOffline(true);
    expect(await device.tab().diagnostics.pathKey(place)).toBe(FAKE_PATH_KEY);
  });
});

describe("the quick switcher (快速切換) on a server's vault", () => {
  test("finds a note by its path token, with the key this device keeps when offline", async () => {
    const server = serverOf();
    const { diagnostics } = await newDevice(server).signIn();
    // Asks for the key, as it does by itself soon after a vault opens.
    await diagnostics.send();
    server.setOffline(true);

    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(page.getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard(pathToken(FAKE_PATH_KEY, "file", notePath(`${NAME}.md`)));
    await expect.poll(paletteRows).toEqual([NAME]);
  });
});

describe("the app's requests to the API", () => {
  test("carry the IDs they are recorded with; those of the log itself are not recorded", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const { diagnostics } = await device.signIn();
    await diagnostics.send();
    await diagnostics.send();

    const listed = device.asked.find(({ url }) => url.endsWith("/api/vaults"));
    const headers = listed?.init.headers ?? {};
    const recorded = server.diagnostics().events.filter((event) => event._tag === "ClientRequest");
    // Vaults are the only ones the fake server is asked for over HTTP.
    expect(recorded.every((event) => event.route === "vaults")).toBe(true);
    expect(recorded.find((event) => event.request === headers[REQUEST_HEADER])).toMatchObject({
      route: "vaults",
      status: 200,
      operation: headers[OPERATION_HEADER],
      request: headers[REQUEST_HEADER],
    });
    expect(headers[REQUEST_HEADER]).toBeDefined();
    // Only the API: a preflight for the rest would go unanswered.
    const others = device.asked.filter(({ url }) => !url.includes("/api/"));
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter(({ init }) => REQUEST_HEADER in init.headers)).toEqual([]);
  });

  test("on an open vault carry them too, over HTTP", async () => {
    const server = serverOf();
    const settings = memorySettings();
    settings.write(
      "kushi-server",
      JSON.stringify({
        server: server.origin,
        tokenEndpoint: `${server.origin}/oauth/token`,
        tokens: { access: "a", refresh: "r", expiresAt: Date.now() + 3_600_000 },
      }),
    );
    settings.write(
      "kushi-last-vault",
      JSON.stringify({ kind: "server", vault: { id: "vault-1", name: "筆記" } }),
    );
    const asked: Asked[] = [];
    const database = `diagnostics-${crypto.randomUUID()}`;
    const cache = `cache-${crypto.randomUUID()}`;
    onTestFinished(() => {
      unmountApps();
      indexedDB.deleteDatabase(database);
      indexedDB.deleteDatabase(cache);
    });
    const fetch: typeof server.fetch = async (url, init) => {
      asked.push({ url, init });
      return {
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(0),
        json: async () => ({
          apiVersion: 1,
          vaults: [{ id: "vault-1", name: "筆記" }],
          entries: [],
          cursor: "1",
        }),
      };
    };
    const diagnostics = createDiagnostics({
      environment: "development",
      commit: undefined,
      fetch,
      settings,
      store: indexedDbDiagnosticStore({ database }),
      lock: database,
    });
    const vaultSource = withKushiServer(fakeVaultSource({}), {
      appOrigin: APP_ORIGIN,
      fetch,
      settings,
      cache,
      redirect: () => undefined,
      diagnostics,
    });
    await show(diagnostics, vaultSource);
    await expect.poll(() => asked.some(({ url }) => url.endsWith("/vault-1/list"))).toBe(true);
    const list = asked.find(({ url }) => url.endsWith("/vault-1/list"));
    expect(list?.init.headers[OPERATION_HEADER]).toMatch(/^[0-9a-f]{32}$/);
    expect(list?.init.headers[REQUEST_HEADER]).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("a problem marker (問題標記)", () => {
  const OFFLINE = "現在離線，連上之後會自動送出，送到之後 agent 才查得到。";
  const WAITING = "還沒送出，之後會自動再試，送到之後 agent 才查得到。";
  const markersOn = (server: FakeKushiServer) =>
    server.diagnostics().events.filter((event) => event._tag === "ProblemMarker");
  const markProblem = async (words: string): Promise<string> => {
    await chooseInVaultMenu("標記問題…");
    await expect.element(page.getByRole("textbox", { name: /剛才發生了什麼/ })).toHaveFocus();
    await userEvent.keyboard(`${words}{Enter}`);
    const code = page.getByRole("status", { name: "編號" });
    await expect.element(code).toBeVisible();
    return code.element().textContent ?? "";
  };

  test("goes to the server at once, after all that was recorded before", async () => {
    const server = serverOf();
    const { diagnostics } = await newDevice(server).signIn();
    await diagnostics.send();
    diagnostics.caught(thrown("之前"), "error");
    const code = await markProblem("剛剛同步很慢");

    await expect
      .poll(() => markersOn(server))
      .toMatchObject([{ code, words: "剛剛同步很慢", vault: "vault-1", source: "app" }]);
    expect(exceptionsOn(server)).toHaveLength(1);
    expect(server.diagnostics().bodies.join()).not.toMatch(/獨特/);
  });

  test("made offline has its code at once, and goes by itself once back", async () => {
    const server = serverOf();
    const { diagnostics } = await newDevice(server).signIn();
    await diagnostics.send();
    server.setOffline(true);
    window.dispatchEvent(new Event("offline"));

    const code = await markProblem("");
    await expect.element(page.getByText(OFFLINE)).toBeVisible();
    expect(markersOn(server)).toEqual([]);

    server.setOffline(false);
    window.dispatchEvent(new Event("online"));
    await expect.poll(() => markersOn(server)).toMatchObject([{ code }]);
    expect(markersOn(server)[0]).not.toHaveProperty("words");
    await expect.element(page.getByText("7 天內有效", { exact: false })).toBeVisible();
  });

  test("that the server does not take though the device is online is told as waiting", async () => {
    const server = serverOf();
    const { diagnostics } = await newDevice(server).signIn();
    await diagnostics.send();
    // The sign-in ran out for good; nothing else asks the server meanwhile.
    server.revokeAll();
    server.expireAccessTokens();
    await markProblem("");
    await expect.element(page.getByText(WAITING)).toBeVisible();
    expect(markersOn(server)).toEqual([]);
  });

  test("is not told as waiting for a server that has no Diagnostic Log", async () => {
    const server = serverOf({ withoutDiagnostics: true });
    const { diagnostics } = await newDevice(server).signIn();
    const { waiting } = diagnostics.mark("");
    expect(await waiting).toBe(false);
  });

  test("made while another tab sends goes as soon as that is done", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const { diagnostics } = await device.signIn();
    await diagnostics.send();
    const { promise: sending, resolve: letGo } = Promise.withResolvers<void>();
    const { promise: held, resolve: has } = Promise.withResolvers<void>();
    const otherTab = navigator.locks.request(device.lock, () => {
      has();
      return sending;
    });
    await held;
    const { code, waiting } = diagnostics.mark("");
    // Its turn is asked for: the marker is kept, and nothing went.
    await expect
      .poll(async () => (await navigator.locks.query()).pending?.map(({ name }) => name))
      .toContain(device.lock);
    expect(markersOn(server)).toEqual([]);

    letGo();
    await otherTab;
    // No clock of the tab's was moved.
    await expect.poll(() => markersOn(server)).toMatchObject([{ code }]);
    expect(await waiting).toBe(false);
  });
});

/** What the page has the browser save, for the rest of the test: each file's name and text. */
const downloads = () => {
  const saved: { readonly name: string; readonly text: Promise<string> }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    // Asked for at once: the page lets the file go once the browser has it.
    saved.push({ name: this.download, text: fetch(this.href).then((file) => file.text()) });
  });
  return saved;
};

describe("the diagnostic file (診斷檔) of local mode", () => {
  const FOLDER = "獨特的目錄";
  const SEARCHED = "獨特的搜尋";
  const FILE_NAME = /^kushi-diagnostics-([0-9A-Z]{3}-[0-9A-Z]{3})\.jsonl$/;

  /** Opens a vault on this computer on its one note, in a new tab of `device`. */
  const openLocal = async (device: ReturnType<typeof newDevice>) => {
    const opened = device.tab();
    const vault = createMemoryVault({
      name: "筆記",
      files: { [`${FOLDER}/${NAME}.md`]: `${CONTENT}\n` },
    });
    const path = `/n/${encodeURIComponent(FOLDER)}/${encodeURIComponent(`${NAME}.md`)}`;
    await show(opened.diagnostics, fakeVaultSource({ start: { _tag: "Ready", vault } }), path);
    return { ...opened, vault };
  };
  const download = async (words: string) => {
    await chooseInVaultMenu("標記問題…");
    await expect.element(page.getByRole("textbox", { name: /剛才發生了什麼/ })).toHaveFocus();
    if (words !== "") await userEvent.keyboard(words);
    await userEvent.click(page.getByRole("button", { name: "下載診斷檔", exact: true }));
  };
  const eventsIn = (text: string): unknown[] =>
    text
      .trimEnd()
      .split("\n")
      .map((line): unknown => JSON.parse(line));

  const tagsIn = (text: string) =>
    eventsIn(text).map((event) => (isRecord(event) ? event["_tag"] : undefined));

  test("holds what this device keeps and the marker, one event on each line, asking no server", async () => {
    const saved = downloads();
    const device = newDevice(serverOf());
    const { diagnostics } = await openLocal(device);
    diagnostics.caught(thrown("之前"), "error");
    await download("打開大筆記時停了好幾秒");

    await expect.poll(() => saved.length).toBe(1);
    const [file] = saved;
    const code = FILE_NAME.exec(file?.name ?? "")?.[1];
    expect(code).toBeDefined();
    const text = (await file?.text) ?? "";
    expect(text.endsWith("\n")).toBe(true);
    const events = eventsIn(text);
    expect(events).toContainEqual(
      expect.objectContaining({ _tag: "UncaughtException", source: "app", environment: "preview" }),
    );
    expect(events).toHaveLength((await device.keptHere()).length);
    expect(events.at(-1)).toMatchObject({
      _tag: "ProblemMarker",
      code,
      words: "打開大筆記時停了好幾秒",
    });
    expect(device.asked).toEqual([]);

    await expect.poll(() => page.getByRole("dialog").query()).toBeNull();
    await expect
      .poll(() => document.querySelector(".notice")?.textContent)
      .toContain(`已下載診斷檔「${file?.name}」`);
  });

  test("leaves out what waits for a server: it is about another vault", async () => {
    const saved = downloads();
    const server = serverOf();
    const device = newDevice(server);
    const remote = await device.signIn();
    server.setOffline(true);
    remote.diagnostics.caught(thrown("遠端"), "error");
    await remote.diagnostics.send();
    unmountApps();

    await openLocal(device);
    await download("");
    await expect.poll(() => saved.length).toBe(1);
    const tags = tagsIn((await saved[0]?.text) ?? "");
    expect(tags).toContain("ProblemMarker");
    expect(tags).not.toContain("UncaughtException");
  });

  test("has no file name, folder name, content or search in it, whatever was recorded", async () => {
    const saved = downloads();
    const device = newDevice(serverOf());
    const { diagnostics, clock, vault } = await openLocal(device);
    const before = notePath(`${FOLDER}/${NAME}.md`);
    const after = notePath(`${FOLDER}/${NAME}二.md`);
    // Local mode's own operations: each kind they record is in the file.
    const line = page.getByText(CONTENT, { exact: true }).last();
    await userEvent.click(line);
    await userEvent.keyboard(`{End}${CONTENT}`);
    clock.advance(60_000);
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await userEvent.keyboard(SEARCHED);
    await userEvent.keyboard("{Escape}");
    await openCommandPalette();
    await userEvent.keyboard("改名{Enter}");
    await expect.element(page.getByRole("textbox", { name: "筆記名稱" })).toHaveFocus();
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}獨特的新檔名{Enter}");
    await expect
      .poll(() => vault.readNote(notePath(`${FOLDER}/獨特的新檔名.md`)))
      .toMatchObject({
        _tag: "Ok",
      });
    diagnostics.caught(thrown(`${before} ${CONTENT}`), "error");
    // One with every path an event can have, whatever the operations record.
    diagnostics.recorder.record({
      _tag: "ServerRequest",
      route: "move",
      durationMs: 1,
      path: fileAt(before),
      to: fileAt(after),
    });
    await download("");

    await expect.poll(() => saved.length).toBe(1);
    const text = (await saved[0]?.text) ?? "";
    const events = eventsIn(text);
    expect(events).toHaveLength((await device.keptHere()).length);
    expect(tagsIn(text)).toEqual(
      expect.arrayContaining(["NoteOpened", "NoteSaved", "EntryMoved", "UncaughtException"]),
    );
    expect(text).not.toMatch(/獨特/);
    expect(text).not.toContain(encodeURIComponent("獨特"));

    // The tokens are those this browser finds the files by.
    const key = (await diagnostics.pathKey({})) ?? panic("no key");
    expect(events).toContainEqual(
      expect.objectContaining({
        path: { token: pathToken(key, "file", before), extension: "md" },
        to: { token: pathToken(key, "file", after), extension: "md" },
      }),
    );
  });

  test("still has the marker where the browser refuses storage", async () => {
    const saved = downloads();
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
      // oxlint-disable-next-line kushi/no-throw -- as a browser with site data blocked does
      if (name.startsWith("diagnostics-")) throw new DOMException("refused", "SecurityError");
      return open(name, version);
    });
    await openLocal(newDevice(serverOf()));
    await download("很慢");
    await expect.poll(() => saved.length).toBe(1);
    expect(eventsIn((await saved[0]?.text) ?? "")).toMatchObject([
      { _tag: "ProblemMarker", words: "很慢" },
    ]);
  });
});

describe("where nothing may leave", () => {
  test("local mode asks for nothing, whatever happens", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const { diagnostics, clock } = device.tab();
    const vault = createMemoryVault({ name: "筆記", files: { [`${NAME}.md`]: CONTENT } });
    diagnostics.caught(thrown("之前"), "error");
    await show(diagnostics, fakeVaultSource({ start: { _tag: "Ready", vault } }));
    diagnostics.caught(thrown("之後"), "error");
    clock.advance(3_600_000);
    window.dispatchEvent(new Event("online"));
    hidePage();
    expect(await diagnostics.send()).toBe("idle");
    expect(device.asked).toEqual([]);

    // Nor later, once a vault on a server is open.
    unmountApps();
    vi.restoreAllMocks();
    const later = await device.signIn();
    await later.diagnostics.send();
    expect(exceptionsOn(server)).toEqual([]);
  });

  test("a browser that refuses storage leaves everything else as it was", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const open = indexedDB.open.bind(indexedDB);
    vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
      // oxlint-disable-next-line kushi/no-throw -- as a browser with site data blocked does
      if (name.startsWith("diagnostics-")) throw new DOMException("refused", "SecurityError");
      return open(name, version);
    });
    const { diagnostics } = await device.signIn();
    diagnostics.caught(thrown("一"), "error");
    expect(await diagnostics.send()).toBe("sent");
    expect(exceptionsOn(server)).toEqual([]);
    expect(document.querySelector(".notice")).toBeNull();

    // But for a marker, which goes from memory.
    const { code, waiting } = diagnostics.mark("很慢");
    expect(await waiting).toBe(false);
    expect(server.diagnostics().events).toMatchObject([{ _tag: "ProblemMarker", code }]);
  });
});

describe("a Local Copy's syncs", () => {
  test("reach the server with their requests' ID, and without any name", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const copies = `copies-${crypto.randomUUID()}`;
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(`獨特的目錄-${crypto.randomUUID()}`, {
      create: true,
    });
    onTestFinished(async () => {
      unmountApps();
      indexedDB.deleteDatabase(copies);
      // A sync the closed app was in may still be writing: the folder is this test's alone.
      await root.removeEntry(folder.name, { recursive: true }).catch(() => undefined);
    });
    const localCopies = indexedDbLocalCopyMemory(copies);
    await localCopies.remember(server.origin, "vault-1", folder);
    offlineAccessSetting(device.settings, server.origin, "vault-1").write("folder");
    /** The operations the vault was opened for, and whether each was a sync. */
    const opened: { readonly operation: string | undefined; readonly inSync?: boolean }[] = [];
    const { diagnostics } = await device.signIn({
      localCopies,
      openVault: ({ operation, inSync, ...at }) => {
        opened.push({ operation, ...(inSync === undefined ? {} : { inSync }) });
        return server.openVault(at);
      },
    });
    const syncs = async () => {
      await diagnostics.send();
      return server.diagnostics().events.flatMap((event) => (event._tag === "Sync" ? [event] : []));
    };

    await expect
      .poll(syncs)
      .toMatchObject([
        { scope: "full", triggers: ["open"], outcome: "ok", downloaded: 1, vault: "vault-1" },
      ]);
    const [first] = await syncs();
    expect(opened).toContainEqual({ operation: first?.operation, inSync: true });
    expect(server.diagnostics().bodies.join()).not.toMatch(/獨特/);
  });

  test("over HTTP tell of the files they fetch in all, not of each request", async () => {
    const server = serverOf();
    const device = newDevice(server);
    const copies = `copies-${crypto.randomUUID()}`;
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(crypto.randomUUID(), { create: true });
    onTestFinished(async () => {
      unmountApps();
      indexedDB.deleteDatabase(copies);
      await root.removeEntry(folder.name, { recursive: true }).catch(() => undefined);
    });
    const localCopies = indexedDbLocalCopyMemory(copies);
    await localCopies.remember(server.origin, "vault-1", folder);
    offlineAccessSetting(device.settings, server.origin, "vault-1").write("folder");

    const content = new TextEncoder().encode(CONTENT);
    const hash = await sha256Hex(content);
    let fetched = 0;
    /** The fake server, with the vault's own routes over HTTP too. */
    const fetch: typeof server.fetch = async (url, init) => {
      const { pathname } = new URL(url);
      const answer = (body: unknown, headers: Record<string, string> = {}) => ({
        status: 200,
        headers: { get: (name: string) => headers[name] ?? null },
        arrayBuffer: async () => content.slice().buffer,
        json: async () => body,
      });
      if (pathname === "/api/vaults/vault-1/list") {
        return answer({
          entries: [
            // Where the Local Copy keeps its state: listed, it is not made there.
            { kind: "folder", path: ".kushi" },
            { kind: "file", path: "a.md", version: "1", hash, size: content.byteLength },
          ],
          cursor: "1",
        });
      }
      if (pathname === "/api/vaults/vault-1/files") {
        fetched += 1;
        return answer(undefined, { "Kushi-Version": "1", "Kushi-Hash": hash });
      }
      return server.fetch(url, init);
    };
    const { diagnostics } = await device.signIn({ localCopies, fetch, openVault: undefined });
    const eventsOf = async (tag: "Sync" | "ClientRequest") => {
      await diagnostics.send();
      return server.diagnostics().events.filter((event) => event._tag === tag);
    };

    await expect.poll(() => eventsOf("Sync")).toMatchObject([{ outcome: "ok", downloaded: 1 }]);
    const [sync] = await eventsOf("Sync");
    const requests = (await eventsOf("ClientRequest")).filter(
      (event) => event.operation === sync?.operation,
    );
    expect(fetched).toBeGreaterThan(0);
    expect(requests).toContainEqual(expect.objectContaining({ route: "list" }));
    expect(requests).not.toContainEqual(expect.objectContaining({ route: "files" }));
  });
});
