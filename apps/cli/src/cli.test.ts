import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { err, match, ok, panic, unreachable } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import {
  Forbidden,
  ServerFailed,
  type ServerVault,
  ServerUnreachable,
} from "@kushi/core/sync/protocol.ts";
import { type CliDeps, runCli } from "./cli.ts";
import { LoginTimedOut, RevocationFailed } from "./server.ts";
import { StoreFailed } from "./store.ts";
import {
  createMemoryFolders,
  createMemoryServers,
  createMemoryStore,
  type MemoryServers,
  type MemoryStore,
} from "./testing.ts";

const SERVER = "https://kushi.example.com";
const PREVIEW = "https://pr-12.kushi.example.workers.dev";
const AT = new Date(2026, 11, 10, 9, 5);

const path = (raw: string): NotePath =>
  match(parseNotePath(raw), { Ok: ({ value }) => value, Err: () => panic(`bad path ${raw}`) });

/** The local folders of the test running now, in memory by path. */
let folders = createMemoryFolders();

/** Every file in the folder `dir`, its text by path. */
const readTree = async (dir: string): Promise<Record<string, string>> => folders.at(dir).files();

/** Writes each file in `files` into the folder `dir`, as another program would. */
const writeTree = async (dir: string, files: Record<string, string>) => {
  const local = folders.at(dir);
  for (const [raw, text] of Object.entries(files)) {
    const written = await local.write(path(raw), encodeUtf8(text), local.hashOf(path(raw)));
    if (written._tag === "Err") return panic(`could not write ${raw}`, written.error);
  }
  return undefined;
};

/** Renames a file or folder in the folder `dir`, as another program would. */
const renameIn = async (dir: string, from: string, to: string) => {
  const local = folders.at(dir);
  const renamed = await local.rename(path(from), path(to), local.hashOf(path(from)));
  if (renamed._tag === "Err") return panic(`could not rename ${from}`, renamed.error);
  return undefined;
};

/** Deletes the empty folder `raw` in the folder `dir`. */
const removeFolder = async (dir: string, raw: string) => {
  const removed = await folders.at(dir).deleteFolder(path(raw));
  if (removed._tag === "Err") return panic(`could not remove ${raw}`, removed.error);
  return undefined;
};

/** Every file in a vault on a server, its text by path. */
const serverTree = async (vault: ServerVault): Promise<Record<string, string>> => {
  const listing = await vault.list();
  if (listing._tag === "Err") return panic("list failed", listing.error);
  const files: Record<string, string> = {};
  for (const entry of listing.value.entries) {
    if (entry.kind !== "file") continue;
    const read = await vault.read(entry.path);
    if (read._tag === "Err") return panic("read failed", read.error);
    files[entry.path] = match(decodeUtf8(read.value.content), {
      Ok: ({ value }) => value,
      Err: () => panic("not UTF-8"),
    });
  }
  return files;
};

/** The version of the file at `raw` on the server, undefined when there is none. */
const versionOf = async (vault: ServerVault, raw: string): Promise<string | undefined> => {
  const listing = await vault.list();
  if (listing._tag === "Err") return panic("list failed", listing.error);
  const entry = listing.value.entries.find((e) => e.path === raw);
  return entry?.kind === "file" ? entry.version : undefined;
};

const writeOnServer = async (vault: ServerVault, raw: string, text: string) => {
  const listing = await vault.list();
  if (listing._tag === "Err") return panic("list failed");
  const entry = listing.value.entries.find((e) => e.path === raw);
  if (entry?.kind === "file") await vault.write(path(raw), encodeUtf8(text), entry.version);
  else await vault.create(path(raw), encodeUtf8(text));
  return undefined;
};

const deleteOnServer = async (vault: ServerVault, raw: string) => {
  const listing = await vault.list();
  if (listing._tag === "Err") return panic("list failed");
  const entry = listing.value.entries.find((e) => e.path === raw);
  if (entry?.kind === "file") await vault.deleteFile(path(raw), entry.version);
  return undefined;
};

/** Waits that end only when told to: the watch's own timing stays out of the way. */
let waiting: (() => void)[] = [];
afterEach(() => {
  waiting = [];
});
const untilStopped = (_ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    waiting.push(resolve);
    signal?.addEventListener("abort", () => resolve());
  });
/** Ends the waits under way, such as the one before connecting again. */
const reconnect = () => waiting.splice(0).forEach((resolve) => resolve());

type Harness = {
  readonly servers: MemoryServers;
  readonly home: string;
  /** Where the CLI keeps tokens, bindings and sync states. */
  readonly store: MemoryStore;
  /** A new empty folder for a vault. */
  readonly folder: (name: string) => Promise<string>;
  /** Runs `kushi …argv` in `cwd`, giving the exit code and what it printed. */
  readonly kushi: (
    cwd: string,
    argv: readonly string[],
    overrides?: Partial<CliDeps>,
  ) => Promise<{ code: number; out: string; err: string }>;
};

const harness = async (): Promise<Harness> => {
  const servers = createMemoryServers();
  const store = createMemoryStore();
  folders = createMemoryFolders();
  const home = "/home/someone";
  return {
    servers,
    home,
    store,
    folder: async (name) => `${home}/${name}`,
    kushi: async (cwd, argv, overrides = {}) => {
      const out: string[] = [];
      const errors: string[] = [];
      const code = await runCli(argv, {
        cwd,
        store,
        openFolder: folders.openFolder,
        stdout: (text) => out.push(text),
        stderr: (text) => errors.push(text),
        openServer: servers.openServer,
        auth: servers.auth,
        now: () => AT,
        platform: "linux",
        choose: async () => 0,
        sleep: async () => {},
        ...overrides,
      });
      return { code, out: out.join("\n"), err: errors.join("\n") };
    },
  };
};

/** A harness signed in to SERVER, with a vault "筆記" bound to a folder "vault". */
const boundVault = async (seed: Record<string, string> = {}) => {
  const h = await harness();
  const id = h.servers.addVault(SERVER, "筆記", { files: seed });
  const dir = await h.folder("vault");
  expect((await h.kushi(h.home, ["login", SERVER])).code).toBe(0);
  expect((await h.kushi(h.home, ["init", dir, "--server", SERVER, "--vault", id])).code).toBe(0);
  return { ...h, dir, vault: h.servers.vault(SERVER, id) };
};

describe("kushi import", () => {
  test("uploads a folder into a new vault and binds the folder to it", async () => {
    const h = await harness();
    const dir = await h.folder("obsidian");
    await writeTree(dir, {
      "散步.md": "走路",
      "日記/2026-12-10.md": "晴",
      "img/a.png": "png",
      "node_modules/x/index.js": "js",
      ".obsidian/workspace.json": "{}",
      ".DS_Store": "junk",
    });
    await h.kushi(h.home, ["login", SERVER]);

    const imported = await h.kushi(h.home, ["import", dir, "--server", SERVER, "--create", "筆記"]);

    expect(imported.code).toBe(0);
    const [vault] = h.servers.vaults(SERVER);
    expect(vault?.name).toBe("筆記");
    const remote = h.servers.vault(SERVER, vault?.id ?? "");
    expect(await serverTree(remote)).toEqual({
      "散步.md": "走路",
      "日記/2026-12-10.md": "晴",
      "img/a.png": "png",
    });
    // Bound: `kushi sync` in the folder needs no URL.
    await writeOnServer(remote, "新.md", "new");
    expect((await h.kushi(dir, ["sync"])).code).toBe(0);
    expect((await readTree(dir))["新.md"]).toBe("new");
  });
});

describe("kushi sync", () => {
  test("brings changes both ways", async () => {
    const h = await boundVault({ "a.md": "server a", "b.md": "server b" });
    expect((await h.kushi(h.dir, ["sync"])).code).toBe(0);
    expect(await readTree(h.dir)).toEqual({ "a.md": "server a", "b.md": "server b" });

    await writeTree(h.dir, { "a.md": "local a", "c.md": "local c" });
    await deleteOnServer(h.vault, "b.md");
    await writeOnServer(h.vault, "d.md", "server d");
    expect((await h.kushi(h.dir, ["sync"])).code).toBe(0);

    const expected = { "a.md": "local a", "c.md": "local c", "d.md": "server d" };
    expect(await readTree(h.dir)).toEqual(expected);
    expect(await serverTree(h.vault)).toEqual(expected);
  });

  test("a note changed on both sides: the server's stays, the local one becomes a conflict copy", async () => {
    const h = await boundVault({ "散步.md": "v0" });
    await h.kushi(h.dir, ["sync"]);
    await writeTree(h.dir, { "散步.md": "mine" });
    await writeOnServer(h.vault, "散步.md", "theirs");

    const synced = await h.kushi(h.dir, ["sync"]);

    const expected = { "散步.md": "theirs", "散步（Kushi 衝突 12-10 09.05）.md": "mine" };
    expect(await readTree(h.dir)).toEqual(expected);
    expect(await serverTree(h.vault)).toEqual(expected);
    expect(synced.out).toContain("散步（Kushi 衝突 12-10 09.05）.md");
  });

  test("another program writing the file while sync downloads it: a conflict copy, nothing written over", async () => {
    const h = await boundVault({ "a.md": "v0" });
    await h.kushi(h.dir, ["sync"]);
    await writeOnServer(h.vault, "a.md", "server");
    // Obsidian saves the note between the sync's look at the folder and its write.
    h.servers.beforeRead(async (read) => {
      if (read === "a.md") await writeTree(h.dir, { "a.md": "obsidian" });
    });

    await h.kushi(h.dir, ["sync"]);

    const expected = { "a.md": "server", "a（Kushi 衝突 12-10 09.05）.md": "obsidian" };
    expect(await readTree(h.dir)).toEqual(expected);
    expect(await serverTree(h.vault)).toEqual(expected);
  });

  test("the device's own state in .kushi/local is never synced", async () => {
    const h = await boundVault({ "a.md": "a" });
    await writeTree(h.dir, { ".kushi/local/tmp/x": "the device's own" });
    await h.kushi(h.dir, ["sync"]);
    await h.kushi(h.dir, ["sync"]);

    expect(Object.keys(await serverTree(h.vault))).toEqual(["a.md"]);
  });

  test("a server speaking a protocol version this CLI does not gives a clear error", async () => {
    const h = await boundVault({});
    h.servers.setApiVersion(SERVER, 99);

    const synced = await h.kushi(h.dir, ["sync"]);

    expect(synced.code).toBe(5);
    expect(synced.err).toContain("99");
    expect(synced.err).toContain("更新 kushi");
  });

  test("--watch brings a change on the server as it is pushed, without waiting to look", async () => {
    const h = await boundVault({ "a.md": "v0" });
    const stop = new AbortController();
    const watching = h.kushi(h.dir, ["sync", "--watch"], {
      sleep: untilStopped,
      signal: stop.signal,
    });

    await vi.waitFor(() => expect(h.vault.subscribers()).toBe(1));
    await writeOnServer(h.vault, "b.md", "later");
    await vi.waitFor(async () =>
      expect(await readTree(h.dir)).toEqual({ "a.md": "v0", "b.md": "later" }),
    );
    stop.abort();

    expect((await watching).code).toBe(0);
  });

  test("--watch, when the connection drops, catches up on what changed meanwhile", async () => {
    const h = await boundVault({ "a.md": "v0" });
    const stop = new AbortController();
    const watching = h.kushi(h.dir, ["sync", "--watch"], {
      sleep: untilStopped,
      signal: stop.signal,
    });
    await vi.waitFor(() => expect(h.vault.subscribers()).toBe(1));

    h.vault.dropConnections();
    await writeOnServer(h.vault, "b.md", "while offline");
    reconnect();

    await vi.waitFor(async () =>
      expect(await readTree(h.dir)).toEqual({ "a.md": "v0", "b.md": "while offline" }),
    );
    stop.abort();
    expect((await watching).code).toBe(0);
  });

  test("--watch, when the server no longer knows its cursor, syncs from scratch and follows on", async () => {
    const h = await boundVault({ "a.md": "v0" });
    const stop = new AbortController();
    const watching = h.kushi(h.dir, ["sync", "--watch"], {
      sleep: untilStopped,
      signal: stop.signal,
    });
    await vi.waitFor(() => expect(h.vault.subscribers()).toBe(1));

    h.vault.forgetCursors();
    await writeOnServer(h.vault, "b.md", "meanwhile");
    reconnect();
    await vi.waitFor(async () =>
      expect(await readTree(h.dir)).toEqual({ "a.md": "v0", "b.md": "meanwhile" }),
    );
    await vi.waitFor(() => expect(h.vault.subscribers()).toBe(1));
    await writeOnServer(h.vault, "c.md", "after");

    await vi.waitFor(async () =>
      expect(await readTree(h.dir)).toEqual({ "a.md": "v0", "b.md": "meanwhile", "c.md": "after" }),
    );
    stop.abort();
    expect((await watching).code).toBe(0);
  });

  test("--watch looks at the local folder every --interval seconds, and sends what changed once it settles", async () => {
    const h = await boundVault({ "a.md": "v0" });
    const stop = new AbortController();
    let ticks = 0;
    const sleep = async (ms: number, signal?: AbortSignal) => {
      if (ms !== 5000) return untilStopped(ms, signal);
      ticks += 1;
      if (ticks === 1) await writeTree(h.dir, { "b.md": "written here" });
      // Tick 2 sees the folder as tick 1 left it, and sends it.
      if (ticks === 3) stop.abort();
      return undefined;
    };

    const watched = await h.kushi(h.dir, ["sync", "--watch", "--interval", "5"], {
      sleep,
      signal: stop.signal,
    });

    expect(watched.code).toBe(0);
    expect(await serverTree(h.vault)).toEqual({ "a.md": "v0", "b.md": "written here" });
  });
});

describe("files that do not sync", () => {
  // Small limits, so the tests need not hold 100 MB.
  const limits = { attachment: 1_000_000, note: 500_000, unhashedUpload: 1_000_000 };
  const big = "x".repeat(1_200_000);

  /** The server, failing with a 503 on any upload of the file at `broken` while `failing()`. */
  const failingOn =
    (servers: MemoryServers, broken: string, failing = () => true): CliDeps["openServer"] =>
    (origin, token) => {
      const client = servers.openServer(origin, token);
      return {
        ...client,
        vault: (id) => {
          const vault = client.vault(id);
          return {
            ...vault,
            create: async (at, content) =>
              at === broken && failing() ? err(new ServerFailed(503)) : vault.create(at, content),
            write: async (at, content, expected) =>
              at === broken && failing()
                ? err(new ServerFailed(503))
                : vault.write(at, content, expected),
          };
        },
      };
    };

  test("1: a file too large is listed on stderr with its size and the limit; the others sync", async () => {
    const h = await boundVault();
    await writeTree(h.dir, { "a.md": "a", "附件/講座錄影.mp4": big });

    const synced = await h.kushi(h.dir, ["sync"], { limits });

    expect(synced.code).toBe(1);
    expect(await serverTree(h.vault)).toEqual({ "a.md": "a" });
    expect(synced.err).toContain("1 個檔案沒同步");
    expect(synced.err).toMatch(/附件\/講座錄影\.mp4 +1\.2 MB，超過 1 MB 的上限/);
  });

  test("a file too large is reported once to the activity log, where another device reads it", async () => {
    // The activity log keeps 90 days, counted from the clock the CLI names conflict copies by.
    vi.useFakeTimers({ toFake: ["Date"], now: AT });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const h = await boundVault();
    await writeTree(h.dir, { "附件/講座錄影.mp4": big });

    const first = await h.kushi(h.dir, ["sync"], { limits });
    const second = await h.kushi(h.dir, ["sync"], { limits });
    const read = await h.vault.asDevice("手機").activity();

    expect([first.err, second.err]).toEqual([
      expect.stringContaining("1 個檔案沒同步"),
      expect.stringContaining("1 個檔案沒同步"),
    ]);
    const reported = read._tag === "Ok" ? read.value.entries.map(({ event }) => event) : [];
    expect(reported.filter((event) => event.type === "unsynced")).toEqual([
      {
        type: "unsynced",
        path: "附件/講座錄影.mp4",
        reason: { _tag: "TooLarge", size: 1_200_000, limit: 1_000_000 },
        keptIn: "vault",
      },
    ]);
  });

  test("with nothing sent but a file left out, stdout does not say all is synced", async () => {
    const h = await boundVault();
    await writeTree(h.dir, { "附件/講座錄影.mp4": big });

    const synced = await h.kushi(h.dir, ["sync"], { limits });

    expect(synced.code).toBe(1);
    expect(synced.out).toBe("沒有變更");
    expect(synced.err).toContain("1 個檔案沒同步");
  });

  test("4: only files the server failed on, each listed to be tried again", async () => {
    const h = await boundVault();
    await writeTree(h.dir, { "a.md": "a", "掃描/合約.pdf": "pdf" });

    const synced = await h.kushi(h.dir, ["sync"], {
      openServer: failingOn(h.servers, "掃描/合約.pdf"),
    });

    expect(synced.code).toBe(4);
    expect(await serverTree(h.vault)).toEqual({ "a.md": "a" });
    expect(synced.err).toMatch(/掃描\/合約\.pdf +伺服器出錯，下次同步再試/);
  });

  test("1: a file too large and one the server failed on, both listed, reasons lined up", async () => {
    const h = await boundVault();
    await writeTree(h.dir, { "附件/講座錄影.mp4": big, "掃描/合約.pdf": "pdf" });

    const synced = await h.kushi(h.dir, ["sync"], {
      limits,
      openServer: failingOn(h.servers, "掃描/合約.pdf"),
    });

    expect(synced.code).toBe(1);
    expect(synced.err.split("\n")).toEqual([
      "2 個檔案沒同步：",
      "  掃描/合約.pdf        伺服器出錯，下次同步再試",
      "  附件/講座錄影.mp4    1.2 MB，超過 1 MB 的上限",
    ]);
  });

  test("0: once everything syncs", async () => {
    const h = await boundVault();
    await writeTree(h.dir, { "附件/講座錄影.mp4": big });
    expect((await h.kushi(h.dir, ["sync"], { limits })).code).toBe(1);

    await writeTree(h.dir, { "附件/講座錄影.mp4": "small now" });
    const synced = await h.kushi(h.dir, ["sync"], { limits });

    expect(synced.code).toBe(0);
    expect(synced.err).toBe("");
  });

  test("--watch goes on past a file too large, telling of it again only once it changes", async () => {
    const h = await boundVault();
    await writeTree(h.dir, { "錄影.mp4": big });
    const stop = new AbortController();
    let ticks = 0;
    // Each change is sent on the tick after it, once the folder has settled.
    const sleep = async (ms: number, signal?: AbortSignal) => {
      if (ms !== 5000) return untilStopped(ms, signal);
      ticks += 1;
      if (ticks === 1) await writeTree(h.dir, { "a.md": "a" });
      if (ticks === 3) await writeTree(h.dir, { "錄影.mp4": "y".repeat(1_300_000) });
      if (ticks === 5) stop.abort();
      return undefined;
    };

    const watched = await h.kushi(h.dir, ["sync", "--watch", "--interval", "5"], {
      limits,
      sleep,
      signal: stop.signal,
    });

    expect(watched.code).toBe(0);
    expect(await serverTree(h.vault)).toEqual({ "a.md": "a" });
    expect(watched.err.split("\n").filter((line) => line.includes("錄影.mp4"))).toEqual([
      "  錄影.mp4    1.2 MB，超過 1 MB 的上限",
      "  錄影.mp4    1.3 MB，超過 1 MB 的上限",
    ]);
  });

  test("--watch tries a file the server failed on again 15 s later, nothing else having changed", async () => {
    const h = await boundVault();
    await writeTree(h.dir, { "合約.pdf": "pdf" });
    let broken = true;
    const stop = new AbortController();
    const waits: number[] = [];
    const sleep = async (ms: number, signal?: AbortSignal) => {
      waits.push(ms);
      if (ms === 15_000) broken = false;
      else return untilStopped(ms, signal);
      return undefined;
    };

    const watching = h.kushi(h.dir, ["sync", "--watch"], {
      openServer: failingOn(h.servers, "合約.pdf", () => broken),
      sleep,
      signal: stop.signal,
    });
    await vi.waitFor(async () => expect(await serverTree(h.vault)).toEqual({ "合約.pdf": "pdf" }));
    stop.abort();

    const watched = await watching;
    expect(watched.code).toBe(0);
    expect(watched.err).toContain("伺服器出錯，下次同步再試");
    expect(waits).toContain(15_000);
  });
});

describe("kushi search", () => {
  test("searches the notes of the bound vault on the server, two-character Chinese words too", async () => {
    const h = await boundVault({
      "日記/今天.md": "# 今天\n天氣很好\n明天也是好天氣",
      "雜記.md": "天氣",
      "附件.txt": "天氣",
    });
    // On the server only, not yet synced: the search asks the server.
    await writeOnServer(h.vault, "新的.md", "下雨的天氣");

    const found = await h.kushi(h.dir, ["search", "天氣"]);

    expect(found.code).toBe(0);
    expect(found.out).toBe(
      [
        "日記/今天.md（2 處）",
        "  2: 天氣很好",
        "  3: 明天也是好天氣",
        "新的.md（1 處）",
        "  1: 下雨的天氣",
        "雜記.md（1 處）",
        "  1: 天氣",
      ].join("\n"),
    );
  });

  test("says so when nothing matches", async () => {
    const h = await boundVault({ "a.md": "Kushi Server" });

    const found = await h.kushi(h.dir, ["search", "kushi cli"]);

    expect(found).toEqual({ code: 0, out: "找不到「kushi cli」", err: "" });
  });

  test("needs something to search for", async () => {
    const h = await boundVault();

    const found = await h.kushi(h.dir, ["search"]);

    expect(found.code).toBe(2);
    expect(found.err).toContain("kushi search <文字>");
  });
});

/** What changed on the server since `cursor`, as `type from→to` or `type path` lines. */
const changesOn = async (vault: ServerVault, cursor: string): Promise<string[]> => {
  const changes = await vault.changesSince(cursor);
  if (changes._tag === "Err") return panic("changesSince failed", changes.error);
  return changes.value.changes.map((change) => {
    switch (change.type) {
      case "moveFile":
      case "moveFolder":
        return `${change.type} ${change.from}→${change.to}`;
      case "create":
        return `create ${change.entry.path}`;
      case "write":
      case "delete":
        return `${change.type} ${change.path}`;
      default:
        return unreachable(change);
    }
  });
};

const cursorOf = async (vault: ServerVault): Promise<string> => {
  const listing = await vault.list();
  if (listing._tag === "Err") return panic("list failed", listing.error);
  return listing.value.cursor;
};

describe("renames", () => {
  test("a note renamed locally is moved on the server, keeping its history; links Obsidian rewrote go up as edits", async () => {
    const h = await boundVault({ "舊.md": "內容", "連結.md": "見 [[舊]]" });
    await h.kushi(h.dir, ["sync"]);
    const before = await versionOf(h.vault, "舊.md");
    const cursor = await cursorOf(h.vault);
    // Obsidian renames the note and rewrites the link to it.
    await renameIn(h.dir, "舊.md", "新.md");
    await writeTree(h.dir, { "連結.md": "見 [[新]]" });

    expect((await h.kushi(h.dir, ["sync"])).code).toBe(0);

    expect(await serverTree(h.vault)).toEqual({ "新.md": "內容", "連結.md": "見 [[新]]" });
    expect(await changesOn(h.vault, cursor)).toEqual(["moveFile 舊.md→新.md", "write 連結.md"]);
    expect(await versionOf(h.vault, "新.md")).toBe(before);
  });

  test("a folder renamed locally is one folder move on the server", async () => {
    const h = await boundVault({
      "舊/a.md": "a",
      "舊/內/b.md": "b",
      "舊/c.png": "png",
      "x.md": "x",
    });
    await h.kushi(h.dir, ["sync"]);
    const cursor = await cursorOf(h.vault);
    await renameIn(h.dir, "舊", "新");

    expect((await h.kushi(h.dir, ["sync"])).code).toBe(0);

    const expected = { "新/a.md": "a", "新/內/b.md": "b", "新/c.png": "png", "x.md": "x" };
    expect(await serverTree(h.vault)).toEqual(expected);
    expect(await readTree(h.dir)).toEqual(expected);
    expect(await changesOn(h.vault, cursor)).toEqual(["moveFolder 舊→新"]);
  });

  test("--watch waits for a folder moved file by file to settle, then sends one folder move", async () => {
    const h = await boundVault({ "舊/a.md": "a", "舊/b.md": "b", "舊/內/c.md": "c" });
    await h.kushi(h.dir, ["sync"]);
    const cursor = await cursorOf(h.vault);
    // Kushi in local mode moves a folder one file at a time, one per look.
    const steps = [
      async () => {
        await folders.at(h.dir).createFolder(path("新/內"));
        await renameIn(h.dir, "舊/a.md", "新/a.md");
      },
      () => renameIn(h.dir, "舊/b.md", "新/b.md"),
      () => renameIn(h.dir, "舊/內/c.md", "新/內/c.md"),
      async () => {
        await removeFolder(h.dir, "舊/內");
        await removeFolder(h.dir, "舊");
      },
    ];
    const stop = new AbortController();
    let ticks = 0;
    const sleep = async (ms: number, signal?: AbortSignal) => {
      if (ms !== 5000) return untilStopped(ms, signal);
      ticks += 1;
      await steps[ticks - 1]?.();
      if (ticks === steps.length + 3) stop.abort();
      return undefined;
    };

    const watched = await h.kushi(h.dir, ["sync", "--watch", "--interval", "5"], {
      sleep,
      signal: stop.signal,
    });

    expect(watched.code).toBe(0);
    expect(await changesOn(h.vault, cursor)).toEqual(["moveFolder 舊→新"]);
    expect(await serverTree(h.vault)).toEqual({
      "新/a.md": "a",
      "新/b.md": "b",
      "新/內/c.md": "c",
    });
  });

  test("a folder moved on another device is renamed here in one step, nothing downloaded again", async () => {
    const h = await boundVault({ "舊/a.md": "a", "舊/內/b.md": "b", "x.md": "x" });
    await h.kushi(h.dir, ["sync"]);
    await h.vault.move(path("舊"), path("甲/新"), { links: "keep" });
    folders.changes(h.dir);
    const reads: string[] = [];
    h.servers.beforeRead(async (read) => {
      reads.push(read);
    });

    expect((await h.kushi(h.dir, ["sync"])).code).toBe(0);

    const expected = { "甲/新/a.md": "a", "甲/新/內/b.md": "b", "x.md": "x" };
    expect(await readTree(h.dir)).toEqual(expected);
    expect(await serverTree(h.vault)).toEqual(expected);
    expect(reads.filter((read) => !read.startsWith(".kushi"))).toEqual([]);
    // The same folder, under its new name: one rename, nothing written.
    expect(folders.changes(h.dir)).toEqual(["rename 舊→甲/新"]);
  });
});

describe("excluded paths", () => {
  test("nothing excluded moves either way, and its going away deletes nothing", async () => {
    const h = await boundVault({
      "a.md": "a",
      ".obsidian/app.json": "server's obsidian",
      "node_modules/x.js": "server's module",
    });
    await writeTree(h.dir, { "node_modules/y.js": "local module", ".git/HEAD": "ref" });

    await h.kushi(h.dir, ["sync"]);

    expect(await readTree(h.dir)).toEqual({
      "a.md": "a",
      "node_modules/y.js": "local module",
      ".git/HEAD": "ref",
    });
    expect(await serverTree(h.vault)).toEqual({
      "a.md": "a",
      ".obsidian/app.json": "server's obsidian",
      "node_modules/x.js": "server's module",
    });
  });

  test("a file moved into an excluded folder is deleted on the server, kept locally", async () => {
    const h = await boundVault({ "a.md": "a" });
    await h.kushi(h.dir, ["sync"]);
    await renameIn(h.dir, "a.md", "node_modules/a.md");

    await h.kushi(h.dir, ["sync"]);

    expect(await serverTree(h.vault)).toEqual({});
    expect(await readTree(h.dir)).toEqual({ "node_modules/a.md": "a" });
  });

  test("moving into and out of an excluded folder is a delete and a create, never a rename", async () => {
    const h = await boundVault({ "a.md": "同" });
    await writeTree(h.dir, { "node_modules/舊.md": "同" });
    await h.kushi(h.dir, ["sync"]);
    const cursor = await cursorOf(h.vault);
    await renameIn(h.dir, "a.md", "node_modules/a.md");
    await renameIn(h.dir, "node_modules/舊.md", "b.md");

    await h.kushi(h.dir, ["sync"]);

    expect(await serverTree(h.vault)).toEqual({ "b.md": "同" });
    expect((await changesOn(h.vault, cursor)).toSorted()).toEqual(["create b.md", "delete a.md"]);
    expect(await readTree(h.dir)).toEqual({ "node_modules/a.md": "同", "b.md": "同" });
  });

  test("after the rules change nothing is deleted; status lists what the server still has; prune-ignored removes it there only", async () => {
    const h = await boundVault({ "drafts/a.md": "draft", "b.md": "b" });
    await h.kushi(h.dir, ["sync"]);
    await writeTree(h.dir, { ".kushi/ignore": "drafts/\n" });

    await h.kushi(h.dir, ["sync"]);
    expect(await readTree(h.dir)).toEqual({
      ".kushi/ignore": "drafts/\n",
      "drafts/a.md": "draft",
      "b.md": "b",
    });
    expect(await serverTree(h.vault)).toEqual({
      ".kushi/ignore": "drafts/\n",
      "drafts/a.md": "draft",
      "b.md": "b",
    });

    const status = await h.kushi(h.dir, ["status"]);
    expect(status.out).toContain("drafts/a.md");

    expect((await h.kushi(h.dir, ["prune-ignored"])).code).toBe(0);
    expect(await serverTree(h.vault)).toEqual({ ".kushi/ignore": "drafts/\n", "b.md": "b" });
    expect((await readTree(h.dir))["drafts/a.md"]).toBe("draft");
    expect((await h.kushi(h.dir, ["status"])).out).not.toContain("drafts/a.md");
  });
});

describe("file names across operating systems", () => {
  test("names this system cannot hold are skipped with a warning and listed by status; nothing is deleted", async () => {
    const h = await boundVault({ "a.md": "a", "問題:冒號.md": "colon", "CON.md": "reserved" });

    const synced = await h.kushi(h.dir, ["sync"], { platform: "win32" });
    await h.kushi(h.dir, ["sync"], { platform: "win32" });

    expect(await readTree(h.dir)).toEqual({ "a.md": "a" });
    expect(Object.keys(await serverTree(h.vault)).toSorted()).toEqual([
      "CON.md",
      "a.md",
      "問題:冒號.md",
    ]);
    expect(synced.err).toContain("問題:冒號.md");
    const status = await h.kushi(h.dir, ["status"], { platform: "win32" });
    expect(status.out).toContain("問題:冒號.md");
    expect(status.out).toContain("CON.md");
  });

  test("on a case-insensitive file system the second of two names differing in case is skipped", async () => {
    const h = await boundVault({ "Note.md": "upper", "note.md": "lower" });

    const synced = await h.kushi(h.dir, ["sync"], { caseSensitive: false });

    expect(Object.keys(await readTree(h.dir))).toHaveLength(1);
    expect(synced.err).toMatch(/note\.md/i);
    expect(Object.keys(await serverTree(h.vault))).toHaveLength(2);
  });
});

describe("signing in to servers", () => {
  test("two servers at once, two folders each bound to its own", async () => {
    const h = await harness();
    const main = h.servers.addVault(SERVER, "筆記", { files: { "main.md": "main" } });
    const preview = h.servers.addVault(PREVIEW, "試", { files: { "preview.md": "preview" } });
    const one = await h.folder("one");
    const two = await h.folder("two");
    await h.kushi(h.home, ["login", SERVER]);
    await h.kushi(h.home, ["login", PREVIEW]);
    await h.kushi(h.home, ["init", one, "--server", SERVER, "--vault", main]);
    await h.kushi(h.home, ["init", two, "--server", PREVIEW, "--vault", preview]);

    await h.kushi(one, ["sync"]);
    await h.kushi(two, ["sync"]);

    expect(await readTree(one)).toEqual({ "main.md": "main" });
    expect(await readTree(two)).toEqual({ "preview.md": "preview" });
  });

  test("init without --vault lists the vaults to choose from", async () => {
    const h = await harness();
    h.servers.addVault(SERVER, "工作");
    const id = h.servers.addVault(SERVER, "日記", { files: { "d.md": "diary" } });
    const dir = await h.folder("diary");
    await h.kushi(h.home, ["login", SERVER]);
    let offered: readonly string[] = [];

    await h.kushi(h.home, ["init", dir, "--server", SERVER], {
      choose: async (_question, options) => {
        offered = options;
        return options.indexOf("日記");
      },
    });
    await h.kushi(dir, ["sync"]);

    expect(offered).toEqual(["工作", "日記"]);
    expect(await readTree(dir)).toEqual({ "d.md": "diary" });
    expect(id).toBeDefined();
  });

  test("tokens are kept apart from the folder, never in its binding", async () => {
    const h = await boundVault({});

    expect([...h.store.tokens().keys()]).toEqual([SERVER]);
    expect(JSON.stringify(h.store.bindings().get(h.dir))).not.toContain("token-");
    expect(Object.keys(await readTree(h.dir))).toEqual([]);
  });

  test("logout revokes the server's token and deletes it", async () => {
    const h = await boundVault({ "a.md": "a" });
    const token = h.store.tokens().get(SERVER)?.accessToken ?? "";
    expect(h.servers.accepts(SERVER, token)).toBe(true);

    expect((await h.kushi(h.home, ["logout", SERVER])).code).toBe(0);

    expect(h.servers.accepts(SERVER, token)).toBe(false);
    expect(h.store.tokens().size).toBe(0);
    const synced = await h.kushi(h.dir, ["sync"]);
    expect(synced.code).toBe(3);
    expect(synced.err).toContain(`kushi login ${SERVER}`);
  });
});

describe("refreshing tokens", () => {
  const TOKENS_FILE = "/home/someone/.config/kushi/tokens.json";

  /** A harness bound to a vault whose access token is about to expire. */
  const expiring = async (seed: Record<string, string>) => {
    const h = await boundVault(seed);
    const tokens = h.store.tokens().get(SERVER) ?? panic("not signed in");
    await h.store.saveTokens(SERVER, { ...tokens, expiresAt: AT.getTime() + 10_000 });
    /** The server hands out a new access token and stops accepting the old one. */
    const rotating: CliDeps["auth"] = {
      ...h.servers.auth,
      refresh: async (origin, current) => {
        const fresh = await h.servers.auth.login(origin);
        if (fresh._tag === "Err") return panic("the memory server always signs in");
        await h.servers.auth.revoke(origin, current);
        return ok(fresh.value);
      },
    };
    return { ...h, rotating };
  };

  test("a refreshed token that cannot be saved is used anyway, with a warning naming the file", async () => {
    const h = await expiring({ "a.md": "a" });
    const unsaved: MemoryStore = {
      ...h.store,
      saveTokens: async () => err(new StoreFailed(TOKENS_FILE, new Error("EACCES"))),
    };

    const synced = await h.kushi(h.dir, ["sync"], { auth: h.rotating, store: unsaved });

    expect(synced.code).toBe(0);
    expect(await readTree(h.dir)).toEqual({ "a.md": "a" });
    expect(synced.err).toContain(TOKENS_FILE);
  });

  test("a refreshed token that is saved gives no warning", async () => {
    const h = await expiring({ "a.md": "a" });
    const before = h.store.tokens().get(SERVER)?.accessToken;

    const synced = await h.kushi(h.dir, ["sync"], { auth: h.rotating });

    expect(synced.code).toBe(0);
    expect(synced.err).toBe("");
    expect(h.store.tokens().get(SERVER)?.accessToken).not.toBe(before);
  });
});

describe("exit codes", () => {
  /** A server at `origin` that cannot be reached. */
  const offline =
    (servers: MemoryServers): CliDeps["openServer"] =>
    (origin, token) => ({
      ...servers.openServer(origin, token),
      apiVersion: async () => err(new ServerUnreachable(new Error("ECONNREFUSED"))),
    });

  test("kushi with no arguments prints the usage with the table of exit codes", async () => {
    const h = await harness();

    const shown = await h.kushi(h.home, []);

    expect(shown.code).toBe(0);
    expect(shown.out).toContain("kushi login <伺服器網址>");
    for (const code of ["0", "1", "2", "3", "4", "5"]) expect(shown.out).toMatch(`  ${code}  `);
    expect(shown.out).toContain("要重新登入或重新授權");
  });

  test("1: a vault the server does not have", async () => {
    const h = await harness();
    await h.kushi(h.home, ["login", SERVER]);

    const bound = await h.kushi(h.home, ["init", "dir", "--server", SERVER, "--vault", "沒有"]);

    expect(bound.code).toBe(1);
    expect(bound.err).toContain("沒有");
  });

  test("1: signing in timed out", async () => {
    const h = await harness();

    const login = await h.kushi(h.home, ["login", SERVER], {
      auth: { ...h.servers.auth, login: async () => err(new LoginTimedOut()) },
    });

    expect(login.code).toBe(1);
    expect(login.err).toContain(`kushi login ${SERVER}`);
  });

  test("2: a missing URL, a URL that is not one, a command there is not", async () => {
    const h = await harness();

    for (const argv of [["login"], ["login", "kushi.example.com"], ["frobnicate"]]) {
      const ran = await h.kushi(h.home, argv);
      expect(ran.code).toBe(2);
      expect(ran.err).toContain("用法：");
    }
  });

  test("3: not signed in to the folder's server", async () => {
    const h = await boundVault();
    await h.store.deleteTokens(SERVER);

    const synced = await h.kushi(h.dir, ["sync"]);

    expect(synced.code).toBe(3);
    expect(synced.err).toContain(`kushi login ${SERVER}`);
  });

  test("3: a token file that cannot be read", async () => {
    const h = await boundVault();
    const file = "/home/someone/.config/kushi/servers/x.json";

    const synced = await h.kushi(h.dir, ["sync"], {
      store: { ...h.store, loadTokens: async () => err(new StoreFailed(file, "not a token file")) },
    });

    expect(synced.code).toBe(3);
    expect(synced.err).toContain(file);
    expect(synced.err).toContain(`kushi login ${SERVER}`);
  });

  test("3: Unauthenticated and Forbidden say different things", async () => {
    const revoked = await boundVault();
    await revoked.servers.auth.revoke(
      SERVER,
      revoked.store.tokens().get(SERVER) ?? panic("not signed in"),
    );
    const forbidden = await boundVault();
    await forbidden.store.saveBinding(forbidden.dir, { server: SERVER, vault: "vault-99" });

    const unauthenticated = await revoked.kushi(revoked.dir, ["sync"]);
    const refused = await forbidden.kushi(forbidden.dir, ["sync"]);

    expect(unauthenticated.code).toBe(3);
    expect(refused.code).toBe(3);
    expect(unauthenticated.err).toContain(`kushi login ${SERVER}`);
    expect(refused.err).toContain(`kushi login ${SERVER}`);
    expect(refused.err).toContain("勾選");
    expect(unauthenticated.err).not.toContain("勾選");
  });

  test("3: a grant without the scope to list vaults says so, not which vault to tick", async () => {
    const h = await harness();
    h.servers.addVault(SERVER, "筆記");
    await h.kushi(h.home, ["login", SERVER]);

    const bound = await h.kushi(h.home, ["init", "dir", "--server", SERVER], {
      openServer: (origin, token) => ({
        ...h.servers.openServer(origin, token),
        listVaults: async () => err(new Forbidden()),
      }),
    });

    expect(bound.code).toBe(3);
    expect(bound.err).toContain("權限");
    expect(bound.err).toContain(`kushi login ${SERVER}`);
    expect(bound.err).not.toContain("筆記庫");
  });

  test("3: sync --watch that loses its sign-in while watching", async () => {
    const h = await boundVault({ "a.md": "v0" });
    const watching = h.kushi(h.dir, ["sync", "--watch"], { sleep: untilStopped });
    await vi.waitFor(() => expect(h.vault.subscribers()).toBe(1));

    await h.servers.auth.revoke(SERVER, h.store.tokens().get(SERVER) ?? panic("not signed in"));
    h.vault.dropConnections();
    reconnect();

    const watched = await watching;
    expect(watched.code).toBe(3);
    expect(watched.err).toContain(`kushi login ${SERVER}`);
  });

  test("4: kushi sync cannot reach the server", async () => {
    const h = await boundVault();

    const synced = await h.kushi(h.dir, ["sync"], { openServer: offline(h.servers) });

    expect(synced.code).toBe(4);
    expect(synced.err).toContain(SERVER);
  });

  test("4: kushi login cannot reach the server, as sync cannot", async () => {
    const h = await harness();

    const login = await h.kushi(h.home, ["login", SERVER], {
      auth: {
        ...h.servers.auth,
        login: async () => err(new ServerUnreachable(new Error("ECONNREFUSED"))),
      },
    });

    expect(login.code).toBe(4);
    expect(login.err).toContain(SERVER);
  });

  test("5: a server too new for this kushi", async () => {
    const h = await boundVault();
    h.servers.setApiVersion(SERVER, 99);

    const searched = await h.kushi(h.dir, ["search", "x"]);

    expect(searched.code).toBe(5);
    expect(searched.err).toContain("更新 kushi");
  });

  test("logout with a token file it cannot read names the file and why", async () => {
    const h = await boundVault();
    const file = "/home/someone/.config/kushi/servers/x.json";

    const out = await h.kushi(h.home, ["logout", SERVER], {
      store: { ...h.store, loadTokens: async () => err(new StoreFailed(file, "not a token file")) },
    });

    expect(out.code).toBe(1);
    expect(out.err).toContain(file);
    expect(out.err).toContain("not a token file");
  });

  test("1: logout that cannot reach the server deletes the tokens and says to revoke on the account page", async () => {
    const h = await boundVault();

    const out = await h.kushi(h.home, ["logout", SERVER], {
      auth: {
        ...h.servers.auth,
        revoke: async () => err(new ServerUnreachable(new Error("ECONNREFUSED"))),
      },
    });

    expect(out.code).toBe(1);
    expect(h.store.tokens().size).toBe(0);
    expect(out.err).toContain(SERVER);
    expect(out.err).toContain("ECONNREFUSED");
    expect(out.err).toContain("帳號頁");
  });

  test("1: logout the server will not confirm names its HTTP status", async () => {
    const h = await boundVault();

    const out = await h.kushi(h.home, ["logout", SERVER], {
      auth: { ...h.servers.auth, revoke: async () => err(new RevocationFailed(500)) },
    });

    expect(out.code).toBe(1);
    expect(out.err).toContain("500");
    expect(out.err).toContain("帳號頁");
  });
});
