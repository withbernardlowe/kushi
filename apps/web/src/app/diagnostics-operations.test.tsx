// What the app does with a vault, in the Diagnostic Log (診斷紀錄): starting,
// opening, saving, renaming, moving, deleting, importing, and what waits
// offline. Exceptions and how events are sent are in diagnostics.test.tsx.
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { indexedDbDiagnosticStore } from "../adapters/diagnostic-store.ts";
import { createDiagnostics, type Diagnostics, noDiagnostics } from "../adapters/diagnostics.ts";
import {
  FAKE_PATH_KEY,
  fakeKushiServer,
  type FakeKushiServer,
} from "../adapters/fake-kushi-server.ts";
import { overHttp } from "../adapters/fake-server-http.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { localCopyAdapter } from "../adapters/local-copy.ts";
import { type SettingStore, withKushiServer } from "../adapters/kushi-server-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  createMemoryRecorder,
  diagnosticId,
  type EventTag,
  type MemoryRecorder,
  OPERATION_HEADER,
  recordingFetch,
  sentEvent,
} from "@kushi/core/sync/diagnostics/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import type { Fetch } from "@kushi/core/sync/http-server-vault.ts";
import { deleteEntry } from "./delete-testing.ts";
import { blankOfTree, drop, droppedFile, droppedFolder } from "./drop-testing.ts";
import { renderApp, showFileTreeIn, unmountApps, withHeldReads } from "./testing.tsx";

const VAULT = "獨特的筆記庫";

// What `expect` gives as any.
const A_NUMBER: unknown = expect.any(Number);
const A_COPY: unknown = expect.stringMatching(/^想法.+\.md$/);
const A_FILE_TOKEN: unknown = expect.stringMatching(/^f-/);

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn(VAULT));
afterEach(() => {
  unmountApps();
});

const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");

const typeAtStart = async (text: string) => {
  await userEvent.click(editor());
  await userEvent.keyboard(`{ControlOrMeta>}{Home}{/ControlOrMeta}${text}`);
};
const renameTo = async (name: string, to: string) => {
  await userEvent.click(row(name), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
  await userEvent.keyboard(`{ControlOrMeta>}a{/ControlOrMeta}${to}{Enter}`);
};
const moveTo = async (name: string, folder: string) => {
  await userEvent.click(row(name), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
  await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
  await userEvent.keyboard(`${folder}{Enter}`);
};
const importDropped = async (dropped: Parameters<typeof drop>[1]) => {
  await expect.poll(() => document.querySelector("[role=treeitem]")).not.toBeNull();
  drop(blankOfTree(), dropped);
  await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "匯入" }));
};

const notes = () =>
  createMemoryVault({
    name: VAULT,
    files: {
      "想法.md": "# 想法\n",
      "索引.md": "[[想法]]\n",
      "專案/計畫.md": "# 計畫\n",
      "專案/草稿/第一版.md": "# 第一版\n",
    },
    folders: ["封存"],
  });

/** The events of the kind `tag`; of notes opened, not those StrictMode's first run of an effect left. */
const eventsOf = (recorder: MemoryRecorder, tag: EventTag) =>
  recorder.events.filter(
    (event) =>
      event._tag === tag &&
      !(event._tag === "NoteOpened" && event.outcome === "left" && event.steps?.read === undefined),
  );

/** The app on `vault`, in local mode, recording in memory. */
const openLocal = async (vault: MemoryVault, path = "/") => {
  const recorder = createMemoryRecorder();
  const clock = createManualClock();
  const { router } = await renderApp(path, fakeVaultSource({ start: { _tag: "Ready", vault } }), {
    clock,
    diagnostics: { ...noDiagnostics, recorder, recorderFor: () => recorder },
  });
  return { recorder, clock, router, of: (tag: EventTag) => eventsOf(recorder, tag) };
};

describe("starting and opening a note", () => {
  test("tells how the start went, with the note the address names", async () => {
    const { of } = await openLocal(notes(), "/n/想法.md");
    await expect.poll(() => of("AppStarted")).toMatchObject([{ outcome: "ready" }]);
    expect(Object.keys(of("AppStarted")[0] ?? {})).toContain("durationMs");
    expect(of("AppStarted")[0]).toMatchObject({
      steps: {
        code: A_NUMBER,
        vault: A_NUMBER,
        list: A_NUMBER,
        note: A_NUMBER,
      },
    });
    unmountApps();

    const bare = await openLocal(notes());
    await expect.poll(() => bare.of("AppStarted")).toMatchObject([{ outcome: "ready" }]);
    expect(bare.of("AppStarted")[0]).not.toHaveProperty("steps.note");
  });

  test("tells where the note came from, its size and each step", async () => {
    const { of } = await openLocal(notes(), "/n/想法.md");
    await expect.poll(() => of("NoteOpened")).toHaveLength(1);
    expect(of("NoteOpened")[0]).toMatchObject({
      outcome: "opened",
      from: "folder",
      path: { kind: "file", path: "想法.md", size: encodeUtf8("# 想法\n").byteLength },
      steps: {
        save: A_NUMBER,
        read: A_NUMBER,
        render: A_NUMBER,
      },
    });
  });

  test("counts putting it on the screen, and is told as opened when left before that", async () => {
    const frames: FrameRequestCallback[] = [];
    const { of } = await openLocal(notes());
    await expect.element(row("想法.md")).toBeVisible();
    const holding = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((frame) => frames.push(frame));
    onTestFinished(() => holding.mockRestore());
    await userEvent.click(row("想法.md"));
    await expect.poll(editorText).toBe("# 想法\n");
    expect(of("NoteOpened")).toEqual([]);
    await userEvent.click(row("索引.md"));
    await expect.poll(editorText).toBe("[[想法]]\n");
    expect(of("NoteOpened")).toMatchObject([{ outcome: "opened", path: { path: "想法.md" } }]);
    for (const frame of frames.splice(0)) frame(performance.now());
    await expect
      .poll(() => of("NoteOpened").at(-1))
      .toMatchObject({ outcome: "opened", path: { path: "索引.md" }, steps: { render: A_NUMBER } });
  });

  test("tells of a note that is not there, and of one the person did not wait for", async () => {
    const { of } = await openLocal(notes(), "/n/沒有.md");
    await expect
      .poll(() => of("NoteOpened"))
      .toMatchObject([{ outcome: "failed", error: "FileNotFound", path: { path: "沒有.md" } }]);
    unmountApps();

    const held = withHeldReads(notes());
    const slow = await openLocal(held.vault);
    await expect.element(row("想法.md")).toBeVisible();
    held.hold();
    await userEvent.click(row("想法.md"));
    await expect.poll(held.heldReads).toBeGreaterThan(0);
    await userEvent.click(row("索引.md"));
    held.releaseReads();
    await expect.poll(editorText).toBe("[[想法]]\n");
    await expect
      .poll(() => slow.of("NoteOpened"))
      .toMatchObject([
        { outcome: "left", path: { path: "想法.md" } },
        { outcome: "opened", path: { path: "索引.md" } },
      ]);
  });
});

describe("saving", () => {
  test("tells of each save that wrote, and why one did not", async () => {
    const vault = notes();
    const { of, clock } = await openLocal(vault, "/n/想法.md");
    await expect.poll(editorText).toBe("# 想法\n");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("想法.md")).toBe("# 新想法\n");
    expect(of("NoteSaved")).toMatchObject([
      {
        outcome: "saved",
        files: 1,
        putBack: false,
        durationMs: 0,
        path: { path: "想法.md", size: encodeUtf8("# 新想法\n").byteLength },
      },
    ]);

    vault.failWrites(true);
    await typeAtStart("更");
    clock.advance(1000);
    await expect.poll(noticeText).toContain("沒有存進去");
    expect(of("NoteSaved").at(-1)).toMatchObject({
      outcome: "failed",
      error: "VaultAccessFailed",
      files: 0,
    });
  });

  test("tells of the conflict copy, as part of the save that made it", async () => {
    const vault = notes();
    const { of, clock } = await openLocal(vault, "/n/想法.md");
    await expect.poll(editorText).toBe("# 想法\n");
    vault.writeOutside("想法.md", "外面的\n");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(editorText).toBe("外面的\n");
    const [saved] = of("NoteSaved");
    expect(saved).toMatchObject({ outcome: "kept-both", files: 1 });
    expect(of("ConflictCopyMade")).toMatchObject([
      {
        operation: saved?.operation,
        path: { path: "想法.md" },
        copy: { path: A_COPY },
      },
    ]);
  });
});

describe("renaming, moving, deleting and importing", () => {
  test("a rename and a folder's move tell both paths and how many files and links", async () => {
    const vault = notes();
    const { of } = await openLocal(vault);
    await renameTo("想法.md", "點子.md");
    await expect.poll(() => vault.textOf("索引.md")).toBe("[[點子]]\n");
    await moveTo("專案", "封存");
    await expect.poll(() => vault.textOf("封存/專案/計畫.md")).toBe("# 計畫\n");
    await expect.poll(() => of("EntryMoved")).toHaveLength(2);
    expect(of("EntryMoved")).toMatchObject([
      {
        how: "rename",
        outcome: "moved",
        path: { kind: "file", path: "想法.md" },
        to: { kind: "file", path: "點子.md" },
        planned: 1,
        files: 1,
        rewritten: 1,
        notRewritten: 0,
      },
      {
        how: "move",
        outcome: "moved",
        path: { kind: "folder", path: "專案" },
        to: { kind: "folder", path: "封存/專案" },
        planned: 2,
        files: 2,
      },
    ]);
  });

  test("a move and a deletion that fail tell why", async () => {
    const vault = notes();
    const { of } = await openLocal(vault);
    await expect.element(row("想法.md")).toBeVisible();
    vault.failWrites(true);
    await moveTo("想法.md", "封存");
    await expect.poll(noticeText).toContain("沒有搬移");
    await deleteEntry("專案");
    await expect.poll(noticeText).toContain("「專案」沒有刪除");
    expect(of("EntryMoved")).toMatchObject([
      { outcome: "failed", error: "VaultAccessFailed", files: 0, to: { path: "封存/想法.md" } },
    ]);
    expect(of("EntryDeleted")).toMatchObject([
      {
        outcome: "failed",
        error: "VaultAccessFailed",
        files: 0,
        path: { kind: "folder", path: "專案" },
        stoppedAt: { kind: "file" },
      },
    ]);
  });

  test("a deletion tells how many files went", async () => {
    const { of } = await openLocal(notes());
    await deleteEntry("專案");
    await expect.poll(noticeText).toContain("已把「專案」");
    await deleteEntry("想法.md");
    await expect.poll(noticeText).toContain("已把「想法」");
    expect(of("EntryDeleted")).toMatchObject([
      { outcome: "deleted", files: 2, path: { kind: "folder", path: "專案" } },
      { outcome: "deleted", files: 1, path: { kind: "file", path: "想法.md" } },
    ]);
  });

  test("an import tells what came in, what did not and why", async () => {
    const vault = notes();
    const { of } = await openLocal(vault);
    await importDropped([droppedFile("想法.md", "# 想法\n"), droppedFile("新.md", "12345")]);
    await expect.poll(noticeText).toContain("已把 1 篇筆記匯入");
    vault.failWrites(true);
    await importDropped([droppedFile("又.md", "1")]);
    await expect.poll(noticeText).toContain("沒有匯入");
    expect(of("FilesImported")).toMatchObject([
      { outcome: "imported", files: 1, failed: 0, skipped: 1, bytes: 5 },
      { outcome: "failed", error: "VaultAccessFailed", files: 0, failed: 1, skipped: 0 },
    ]);
  });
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

/** Signs in to `server` and opens the app at `path` on its one vault, recording to `diagnostics`. */
const openRemote = async (
  server: FakeKushiServer,
  diagnostics: Diagnostics,
  path: string,
  settings = memorySettings(),
  /** Asks for the vault over HTTP with this, in place of the fake server's own `openVault`. */
  overHttpWith?: Fetch,
) => {
  const cache = `cache-${crypto.randomUUID()}`;
  onTestFinished(() => {
    unmountApps();
    indexedDB.deleteDatabase(cache);
  });
  const redirects: string[] = [];
  const source = (callback?: string) =>
    withKushiServer(fakeVaultSource({}), {
      appOrigin: "https://app.kushi.test",
      fetch: overHttpWith ?? server.fetch,
      ...(overHttpWith === undefined ? { openVault: server.openVault } : {}),
      settings,
      cache,
      redirect: (url) => redirects.push(url),
      callback,
      diagnostics,
    });
  await source().server?.signIn(server.origin);
  const callback = server.approve(redirects[0] ?? panic("never sent to sign in"));
  const clock = createManualClock();
  const { router } = await renderApp(path, source(callback), { clock, diagnostics });
  return { clock, router };
};

const goOffline = (server: FakeKushiServer) => {
  server.setOffline(true);
  window.dispatchEvent(new Event("offline"));
};
const goOnline = (server: FakeKushiServer) => {
  server.setOffline(false);
  window.dispatchEvent(new Event("online"));
};

describe("on a Kushi server", () => {
  test("tells of losing it, what waited, what was sent and the conflict copy", async () => {
    const server = fakeKushiServer({
      vaults: { [VAULT]: { files: { "想法.md": "# 想法\n", "索引.md": "索引\n" } } },
    });
    const recorder = createMemoryRecorder();
    const of = (tag: EventTag) => eventsOf(recorder, tag);
    const { clock } = await openRemote(
      server,
      { ...noDiagnostics, recorder, recorderFor: () => recorder },
      "/n/想法.md",
    );
    await expect.poll(editorText).toBe("# 想法\n");
    goOffline(server);
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(() => of("NoteSaved")).toMatchObject([{ outcome: "saved" }]);
    await userEvent.click(row("索引.md"));
    await expect.poll(() => of("NoteOpened")).toHaveLength(2);
    await userEvent.click(row("想法.md"));
    await expect.poll(() => of("NoteOpened")).toHaveLength(3);
    expect(of("NoteOpened")).toMatchObject([
      { outcome: "opened", from: "server" },
      { path: { path: "索引.md" } },
      { outcome: "opened", from: "waiting" },
    ]);

    const there = await server.vault(VAULT).read(notePath("想法.md"));
    if (there._tag === "Err") return panic("the note is on the server");
    await server
      .vault(VAULT)
      .write(notePath("想法.md"), encodeUtf8("別的裝置\n"), there.value.version);
    goOnline(server);
    await expect
      .poll(() => of("PendingSent")[0], { timeout: 5000 })
      .toMatchObject({ outcome: "sent", waiting: 1, sent: 1, left: 0, conflictCopies: 1 });
    // StrictMode starts twice: a second adapter on the same cache tells of it, and may send, too.
    expect(of("ConnectionChanged")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ server: "unreachable", waiting: 0 }),
        expect.objectContaining({ server: "reached", waiting: 1 }),
      ]),
    );
    const copy = of("ConflictCopyMade")[0];
    expect(copy).toMatchObject({ path: { path: "想法.md" } });
    expect(of("PendingSent").map(({ operation }) => operation)).toContain(copy?.operation);
    return undefined;
  });
});

describe("the requests of an operation on a server", () => {
  const NOTE = notePath("想法.md");

  /** The app over HTTP: what it recorded, and what it asked the vault for, with the operation's ID. */
  const openOverHttp = async (files: Record<string, string>, path: string) => {
    const server = fakeKushiServer({ vaults: { [VAULT]: { files, folders: ["封存"] } } });
    const vault = server.vault(VAULT);
    const recorder = createMemoryRecorder();
    const requests: { readonly what: string; readonly operation: string | undefined }[] = [];
    const answer = overHttp(vault);
    let reachable = true;
    const fetch: Fetch = async (url, init) => {
      if (!url.startsWith(`${server.origin}/api/vaults/`)) return server.fetch(url, init);
      const route = new URL(url).pathname.split("/").at(-1) ?? "";
      requests.push({ what: `${init.method} ${route}`, operation: init.headers[OPERATION_HEADER] });
      return reachable ? answer(url, init) : Promise.reject(new TypeError("Failed to fetch"));
    };
    let ids = 0;
    const { clock } = await openRemote(
      server,
      {
        ...noDiagnostics,
        recorder,
        recorderFor: () => recorder,
        fetch: (inner, about) =>
          recordingFetch(inner, {
            recorder,
            newId: () => diagnosticId(`request-${++ids}`),
            operation: about?.operation,
          }),
      },
      path,
      memorySettings(),
      fetch,
    );
    /** What was asked for as part of the last operation told as `tag`, once there is one. */
    const requestsOf = async (tag: EventTag) => {
      await expect.poll(() => eventsOf(recorder, tag).length).toBeGreaterThan(0);
      const operation = eventsOf(recorder, tag).at(-1)?.operation ?? panic("no operation");
      return requests.filter((each) => each.operation === operation).map(({ what }) => what);
    };
    const reach = (on: boolean) => {
      reachable = on;
      window.dispatchEvent(new Event(on ? "online" : "offline"));
    };
    const writeElsewhere = async (text: string) => {
      const there = await vault.read(NOTE);
      if (there._tag === "Err") return panic("the note is on the server");
      return vault.write(NOTE, encodeUtf8(text), there.value.version);
    };
    return { clock, vault, recorder, requestsOf, reach, writeElsewhere };
  };

  test("opening a note, and a save that made a conflict copy", async () => {
    const { clock, recorder, requestsOf, writeElsewhere } = await openOverHttp(
      { "想法.md": "# 想法\n" },
      "/n/想法.md",
    );
    await expect.poll(editorText).toBe("# 想法\n");
    expect(await requestsOf("NoteOpened")).toEqual(["GET files"]);

    await typeAtStart("新");
    await writeElsewhere("別的裝置\n");
    clock.advance(1000);
    await expect.poll(editorText).toBe("別的裝置\n");
    expect(eventsOf(recorder, "NoteSaved")).toMatchObject([{ outcome: "kept-both" }]);
    // Refused, the changes looked at for a rename's rewrites, read again, and the copy made.
    expect(await requestsOf("NoteSaved")).toEqual([
      "PUT files",
      "GET changes",
      "GET files",
      "PUT files",
    ]);
  });

  test("renaming, deleting a folder and importing", async () => {
    const { vault, requestsOf } = await openOverHttp(
      { "想法.md": "# 想法\n", "索引.md": "[[想法]]\n", "專案/計畫.md": "# 計畫\n" },
      "/",
    );
    await renameTo("想法.md", "點子.md");
    await expect.element(row("點子.md")).toBeVisible();
    expect(await requestsOf("EntryMoved")).toEqual(["POST move"]);

    await deleteEntry("專案");
    await expect.poll(noticeText).toContain("已把「專案」");
    const deleting = await requestsOf("EntryDeleted");
    expect(deleting.filter((what) => !what.startsWith("GET"))).toEqual([
      "DELETE files",
      "DELETE folders",
    ]);
    expect(new Set(deleting)).toContain("GET changes");

    await importDropped([droppedFolder("匯入", [droppedFile("新.md", "1")])]);
    await expect.poll(noticeText).toContain("已把 1 篇筆記匯入");
    expect(await requestsOf("FilesImported")).toEqual(["GET changes", "PUT folders", "PUT files"]);
    expect((await vault.read(notePath("匯入/新.md")))._tag).toBe("Ok");
  });

  test("sending what waited offline", async () => {
    const { clock, recorder, requestsOf, reach } = await openOverHttp(
      { "想法.md": "# 想法\n" },
      "/n/想法.md",
    );
    await expect.poll(editorText).toBe("# 想法\n");
    reach(false);
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(() => eventsOf(recorder, "NoteSaved")).toMatchObject([{ outcome: "saved" }]);
    expect(await requestsOf("NoteSaved")).toEqual([]);
    reach(true);
    expect((await requestsOf("PendingSent"))[0]).toBe("PUT files");
  });
});

describe("where a note opened came from", () => {
  test("the notes kept on this device, when the server cannot be reached", async () => {
    const server = fakeKushiServer({
      vaults: { [VAULT]: { files: { "想法.md": "# 想法\n", "索引.md": "索引\n" } } },
    });
    const recorder = createMemoryRecorder();
    const opened = () => eventsOf(recorder, "NoteOpened");
    await openRemote(
      server,
      { ...noDiagnostics, recorder, recorderFor: () => recorder },
      "/n/想法.md",
    );
    await expect.poll(opened).toHaveLength(1);
    await userEvent.click(row("索引.md"));
    await expect.poll(opened).toHaveLength(2);
    goOffline(server);
    await userEvent.click(row("想法.md"));
    await expect.poll(editorText).toBe("# 想法\n");
    await expect.poll(opened).toMatchObject([
      { outcome: "opened", from: "server" },
      { outcome: "opened", from: "server" },
      { outcome: "opened", from: "cache", path: { path: "想法.md" } },
    ]);
  });

  test("the server, for a Local Copy whose folder does not have it yet, and then the folder", async () => {
    const memory = createMemoryServerVault({ files: { "想法.md": "# 想法\n" } });
    const root = await navigator.storage.getDirectory();
    const name = `note-source-${crypto.randomUUID()}`;
    const folder = await root.getDirectoryHandle(name, { create: true });
    // The first sync waits for its list, so nothing comes down.
    const { promise: listing, resolve: letSync } = Promise.withResolvers<void>();
    const adapter = localCopyAdapter({
      name: VAULT,
      vaultId: "vault-1",
      folder,
      server: {
        ...memory,
        list: async () => {
          await listing;
          return memory.list();
        },
      },
      origin: `https://${name}.test`,
      offlineAccess: { read: () => "folder", write: () => undefined },
      events: new EventTarget(),
    });
    onTestFinished(async () => {
      unmountApps();
      await root.removeEntry(name, { recursive: true }).catch(() => undefined);
    });
    const { remote } = adapter.vault;
    const sourceOf = async () => {
      const read = await adapter.vault.readNote(notePath("想法.md"));
      return read._tag === "Ok" ? remote.noteFrom?.(read.value) : read.error._tag;
    };
    expect(await sourceOf()).toBe("server");
    letSync();
    await expect.poll(() => remote.firstSyncDone?.()).toBe(true);
    expect(await sourceOf()).toBe("folder");
  });
});

/** A Diagnostic Log as the app has it, with storage of its own. */
const realDiagnostics = (server: FakeKushiServer | undefined, settings = memorySettings()) => {
  const database = `diagnostics-${crypto.randomUUID()}`;
  onTestFinished(() => {
    unmountApps();
    indexedDB.deleteDatabase(database);
  });
  const store = indexedDbDiagnosticStore({ database });
  const diagnostics = createDiagnostics({
    environment: "preview",
    commit: "0123456",
    fetch: server?.fetch ?? (() => panic("local mode asks for nothing")),
    settings,
    store,
    lock: database,
  });
  return { diagnostics, store };
};

const FILES = {
  "獨特甲.md": "獨特的內容\n",
  "獨特乙.md": "[[獨特甲]]\n",
  "獨特目錄/獨特丙.md": "獨特的內容\n",
};
const FOLDERS = ["獨特封存"];

/** Opens, saves (with a conflict), renames, moves, deletes and imports, in the app shown. */
const doEverything = async (
  clock: ReturnType<typeof createManualClock>,
  changeOutside: () => unknown,
) => {
  await expect.poll(editorText).toBe("獨特的內容\n");
  await typeAtStart("獨特的字");
  clock.advance(1000);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await typeAtStart("獨特的修改");
  // Once something is typed: before that, a change pushed from elsewhere is just shown.
  await changeOutside();
  clock.advance(1000);
  await expect.poll(editorText).toBe("獨特的別處\n");
  await renameTo("獨特甲.md", "獨特丁.md");
  await expect.element(row("獨特丁.md")).toBeVisible();
  await moveTo("獨特目錄", "獨特封存");
  await expect.element(row("獨特目錄")).toBeVisible();
  await deleteEntry("獨特乙.md");
  await expect.poll(noticeText).toContain("已把「獨特乙」");
  await importDropped([droppedFolder("獨特匯入", [droppedFile("獨特戊.md", "獨特的內容")])]);
  await expect.poll(noticeText).toContain("已把 1 篇筆記匯入");
};

const EVERY_KIND: readonly EventTag[] = [
  "AppStarted",
  "NoteOpened",
  "NoteSaved",
  "ConflictCopyMade",
  "EntryMoved",
  "EntryDeleted",
  "FilesImported",
];

describe("names and content stay on the device", () => {
  test("through every operation on a server, offline ones too", async () => {
    const server = fakeKushiServer({ vaults: { [VAULT]: { files: FILES, folders: FOLDERS } } });
    const settings = memorySettings();
    const { diagnostics } = realDiagnostics(server, settings);
    const { clock } = await openRemote(server, diagnostics, "/n/獨特甲.md", settings);
    await doEverything(clock, async () => {
      const vault = server.vault(VAULT);
      const there = await vault.read(notePath("獨特甲.md"));
      if (there._tag === "Err") return panic("the note is on the server");
      return vault.write(notePath("獨特甲.md"), encodeUtf8("獨特的別處\n"), there.value.version);
    });
    goOffline(server);
    await deleteEntry("獨特丁.md");
    await expect.poll(noticeText).toContain("已把「獨特丁」");
    goOnline(server);
    const sent = () => new Set(server.diagnostics().events.map((event) => event._tag));
    await expect
      .poll(async () => {
        await diagnostics.send();
        return sent().has("PendingSent");
      })
      .toBe(true);

    expect([...sent()]).toEqual(
      expect.arrayContaining([...EVERY_KIND, "ConnectionChanged", "PendingSent"]),
    );
    expect(server.diagnostics().bodies.join()).not.toMatch(/獨特/);
    // A move is told by both tokens.
    const moved = server.diagnostics().events.find((event) => event._tag === "EntryMoved");
    expect(moved).toMatchObject({
      path: { token: A_FILE_TOKEN, extension: "md" },
      to: { token: A_FILE_TOKEN, extension: "md" },
    });
  });

  test("in local mode everything is kept here, and would leave without them", async () => {
    const { diagnostics, store } = realDiagnostics(undefined);
    const vault = createMemoryVault({ name: VAULT, files: FILES, folders: FOLDERS });
    const clock = createManualClock();
    await renderApp("/n/獨特甲.md", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
      clock,
      diagnostics,
    });
    await doEverything(clock, () => vault.writeOutside("獨特甲.md", "獨特的別處\n"));
    expect(await diagnostics.send()).toBe("idle");

    const kept = await store.events.read(undefined, 1000);
    expect([...new Set(kept.map((event) => event._tag))]).toEqual(
      expect.arrayContaining([...EVERY_KIND]),
    );
    const file = JSON.stringify(kept.map((event) => sentEvent(event, FAKE_PATH_KEY)));
    expect(file).not.toMatch(/獨特/);
  });
});

test("what is recorded holds nothing up, whatever its storage does", async () => {
  const never = () => new Promise<never>(() => undefined);
  const stuck = createDiagnostics({
    environment: "preview",
    commit: undefined,
    fetch: never,
    settings: memorySettings(),
    store: {
      events: { add: never, read: never, remove: never },
      readKey: never,
      writeKey: never,
      keepKey: never,
    },
    lock: crypto.randomUUID(),
  });
  onTestFinished(stuck.start());
  const vault = createMemoryVault({ name: VAULT, files: FILES, folders: FOLDERS });
  const clock = createManualClock();
  await renderApp("/n/獨特甲.md", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
    clock,
    diagnostics: stuck,
  });
  await doEverything(clock, () => vault.writeOutside("獨特甲.md", "獨特的別處\n"));
  expect(vault.textOf("獨特丁.md")).toBe("獨特的別處\n");
  expect(vault.textOf("獨特封存/獨特目錄/獨特丙.md")).toBe("獨特的內容\n");
  expect(vault.textOf("獨特匯入/獨特戊.md")).toBe("獨特的內容");
});
