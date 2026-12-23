// The pending list (待送清單) as the tabs of one browser share it: each tab a
// vault of its own on the same server, over the same cache in IndexedDB.
import { afterEach, describe, expect, test, vi } from "vitest";
import { FileNotFound, type FileVersion, type Vault } from "@kushi/core/core/vault/index.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  createMemoryServerVault,
  type Cursor,
  type MemoryServerVault,
  ServerUnreachable,
  type ServerVault,
  type SizeLimits,
} from "@kushi/core/sync/index.ts";
import { kushiServerAdapter } from "./kushi-server-vault.ts";
import { indexedDbCache, type LocalCache } from "./local-cache.ts";
import type { RemoteVault } from "./remote-vault.ts";

const AT = new Date(2026, 11, 10, 9, 5);
const COPY = "a（Kushi 衝突 12-10 09.05）.md";
const SECOND_COPY = "a（Kushi 衝突 12-10 09.05 2）.md";

const databases: string[] = [];
const databaseName = () => {
  const name = `shared-pending-list-test-${crypto.randomUUID()}`;
  databases.push(name);
  return name;
};

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    databases.splice(0).map(
      (name) =>
        new Promise((resolve) => {
          indexedDB.deleteDatabase(name).onsuccess = resolve;
        }),
    ),
  );
});

/**
 * `memory` as one tab reaches it: cut off, or with the answer to the next
 * write or create lost; `keepsNothing` has the browser refuse to keep its list.
 */
const reachedBy = (memory: ServerVault) => {
  const state = { reachable: true, loseNextAnswer: false, keepsNothing: false };
  const guarded =
    <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
    async (...args: A) =>
      state.reachable ? call(...args) : err(new ServerUnreachable("offline"));
  /** `answer`, lost with the connection when it is to be. */
  const losable = <T extends { readonly _tag: string }>(answer: T) => {
    if (!state.loseNextAnswer || answer._tag === "Err") return answer;
    Object.assign(state, { reachable: false, loseNextAnswer: false });
    return err(new ServerUnreachable("the answer was lost"));
  };
  const server: ServerVault = {
    ...memory,
    apiVersion: guarded(memory.apiVersion),
    list: guarded(memory.list),
    changesSince: guarded((cursor: Cursor) => memory.changesSince(cursor)),
    read: guarded(memory.read),
    readMany: guarded(memory.readMany),
    write: guarded(async (...args: Parameters<ServerVault["write"]>) =>
      losable(await memory.write(...args)),
    ),
    create: guarded(async (...args: Parameters<ServerVault["create"]>) =>
      losable(await memory.create(...args)),
    ),
    createFolder: guarded(memory.createFolder),
    deleteFile: guarded(memory.deleteFile),
    deleteFolder: guarded(memory.deleteFolder),
    report: guarded(memory.report),
  };
  return { state, server };
};

type TabOptions = {
  /** The tab hears nothing of what the others change, as when it was asleep. */
  readonly missesNotices?: boolean;
};

/** A server holding `files`, and the tabs of one browser on it. */
const browserOn = (
  files: Record<string, string>,
  { limits }: { readonly limits?: SizeLimits } = {},
) => {
  const memory = createMemoryServerVault({ files }, limits === undefined ? {} : { limits });
  const database = databaseName();
  const openTab = async ({ missesNotices = false }: TabOptions = {}) => {
    const { state, server } = reachedBy(memory);
    const events = new EventTarget();
    const own = indexedDbCache(database, "vault");
    const cache: LocalCache = {
      ...own,
      updatePending: async (change) => (state.keepsNothing ? undefined : own.updatePending(change)),
      ...(missesNotices ? { onPendingChanged: () => {} } : {}),
    };
    const { vault, capabilities } = kushiServerAdapter("筆記", server, {
      cache,
      events,
      now: () => AT,
    });
    await vault.listTree();
    const goOffline = () => {
      state.reachable = false;
      events.dispatchEvent(new Event("offline"));
    };
    const goOnline = () => {
      state.reachable = true;
      events.dispatchEvent(new Event("online"));
    };
    const watch = () => {
      const told: string[] = [];
      capabilities.watch?.((path) => told.push(path));
      return told;
    };
    const trash = async (raw: string, version: FileVersion) =>
      (capabilities.trashFile ?? panic("no trashFile"))(notePath(raw), version);
    return { vault, state, cache, goOffline, goOnline, watch, trash };
  };
  return { memory, database, openTab };
};

/** Has the browser refuse IndexedDB, as where site data is blocked: a version of 0 is an error. */
const refuseIndexedDb = () => {
  const open = indexedDB.open.bind(indexedDB);
  return vi.spyOn(indexedDB, "open").mockImplementation((name) => open(name, 0));
};

const read = async (vault: Vault, raw: string) => {
  const note = await vault.readNote(notePath(raw));
  return note._tag === "Ok" ? note.value : panic(`${raw} is not readable`, note.error);
};

/** Writes `text` over the note at `raw`, as held at `held` (as it is now, unless told). */
const write = async (vault: Vault, raw: string, text: string, held?: FileVersion) => {
  const expected = held ?? (await read(vault, raw)).version;
  const written = await vault.writeNote(notePath(raw), text, expected);
  return written._tag === "Ok" ? written.value : panic(`${raw} was not written`, written.error);
};

const create = async (vault: Vault, raw: string, text: string) => {
  const created = await vault.createNote(notePath(raw), text);
  return created._tag === "Ok" ? created.value : panic(`${raw} was not created`, created.error);
};

/** The paths `vault` lists at the top. */
const listedIn = async (vault: Vault) => {
  const tree = await vault.listTree();
  return tree._tag === "Ok"
    ? tree.value.map((entry) => entry.path).toSorted()
    : panic("not listed", tree.error);
};

/** Every note on the server, with its text. */
const notesOn = async (server: ServerVault): Promise<Record<string, string>> => {
  const listing = await server.list();
  if (listing._tag === "Err") return panic("the server does not list", listing.error);
  const notes: Record<string, string> = {};
  for (const entry of listing.value.entries) {
    if (entry.kind !== "file") continue;
    const file = await server.read(entry.path);
    notes[entry.path] =
      file._tag === "Ok" ? new TextDecoder().decode(file.value.content) : file.error._tag;
  }
  return notes;
};

const writeElsewhere = async (memory: MemoryServerVault, raw: string, text: string) => {
  const phone = memory.asDevice("phone");
  const held = await phone.read(notePath(raw));
  if (held._tag === "Err") return panic(`${raw} is not readable`, held.error);
  return phone.write(notePath(raw), encodeUtf8(text), held.value.version);
};

const allSent = (vault: RemoteVault) =>
  vi.waitFor(() => {
    expect(vault.remote.online()).toBe(true);
    expect(vault.remote.pending()).toBe(0);
    expect(vault.remote.syncing()).toBe(false);
  });

describe("changes two tabs make offline", () => {
  test("all wait in one list, and the tab left open sends them all", async () => {
    const { memory, openTab } = browserOn({ "a.md": "一", "b.md": "二" });
    const [first, second] = [await openTab(), await openTab()];
    const a = (await read(first.vault, "a.md")).version;
    const b = (await read(second.vault, "b.md")).version;
    first.goOffline();
    second.goOffline();

    await write(first.vault, "a.md", "一改", a);
    await write(second.vault, "b.md", "二改", b);
    // The first tab closes: it never reaches the server again.
    second.goOnline();
    await allSent(second.vault);

    expect(await notesOn(memory)).toEqual({ "a.md": "一改", "b.md": "二改" });
  });

  test("show in the other tab: its list, its count, and the note read again", async () => {
    const { openTab } = browserOn({ "a.md": "一" });
    const [first, second] = [await openTab(), await openTab({ missesNotices: true })];
    const { version } = await read(first.vault, "a.md");
    first.goOffline();
    second.goOffline();

    await write(first.vault, "a.md", "一改", version);
    await create(first.vault, "新.md", "新");

    expect(await listedIn(second.vault)).toEqual(["a.md", "新.md"]);
    expect(second.vault.remote.pending()).toBe(2);
    expect((await read(second.vault, "a.md")).text).toBe("一改");
  });

  test("are told at once to a tab watching the vault", async () => {
    const { openTab } = browserOn({ "a.md": "一" });
    const [first, second] = [await openTab(), await openTab()];
    const { version } = await read(first.vault, "a.md");
    first.goOffline();
    second.goOffline();
    const told = second.watch();

    await write(first.vault, "a.md", "一改", version);

    await vi.waitFor(() => expect(told).toEqual(["a.md"]));
    expect(second.vault.remote.pending()).toBe(1);
    expect((await read(second.vault, "a.md")).text).toBe("一改");
  });

  test("to the same note: the second to save, not having seen the first, is told it changed", async () => {
    const { memory, openTab } = browserOn({ "a.md": "一" });
    const [first, second] = [await openTab(), await openTab()];
    const { version } = await read(first.vault, "a.md");
    first.goOffline();
    second.goOffline();

    await write(first.vault, "a.md", "先存", version);
    const late = await second.vault.writeNote(notePath("a.md"), "後存", version);

    expect(late).toMatchObject({ _tag: "Err", error: { _tag: "ChangedOutside" } });
    first.goOnline();
    await allSent(first.vault);
    expect(await notesOn(memory)).toEqual({ "a.md": "先存" });
  });

  test("a note created at one path by both is refused to the second", async () => {
    const { openTab } = browserOn({});
    const [first, second] = [await openTab(), await openTab()];
    first.goOffline();
    second.goOffline();

    const made = await Promise.all([
      first.vault.createNote(notePath("新.md"), "一"),
      second.vault.createNote(notePath("新.md"), "二"),
    ]);

    expect(made.map((each) => each._tag).toSorted()).toEqual(["Err", "Ok"]);
    await vi.waitFor(() => expect(first.vault.remote.pending()).toBe(1));
  });
});

describe("sending a list two tabs hold", () => {
  test.each(["the tab that wrote last", "the other tab"])(
    "%s first makes no conflict copy of a note written again",
    async (which) => {
      const { memory, openTab } = browserOn({ "a.md": "一" });
      const first = await openTab();
      const { version } = await read(first.vault, "a.md");
      first.goOffline();
      const once = await write(first.vault, "a.md", "一改", version);
      // Both hold the same list now.
      const second = await openTab({ missesNotices: true });
      second.goOffline();
      await write(first.vault, "a.md", "一再改", once);

      const order = which === "the other tab" ? [second, first] : [first, second];
      for (const tab of order) tab.goOnline();
      for (const tab of order) await allSent(tab.vault);

      expect(await notesOn(memory)).toEqual({ "a.md": "一再改" });
    },
  );

  test("both at once sends each change once", async () => {
    const { memory, openTab } = browserOn({ "a.md": "一" });
    const [first, second] = [await openTab(), await openTab()];
    const { version } = await read(first.vault, "a.md");
    first.goOffline();
    second.goOffline();
    await write(first.vault, "a.md", "一改", version);
    await create(second.vault, "新.md", "新");
    const creates = vi.spyOn(memory, "create");

    first.goOnline();
    second.goOnline();
    await Promise.all([allSent(first.vault), allSent(second.vault)]);

    expect(await notesOn(memory)).toEqual({ "a.md": "一改", "新.md": "新" });
    expect(creates).toHaveBeenCalledTimes(1);
  });

  test("waits while another tab sends it, writing offline meanwhile, and then finds nothing left", async () => {
    const { memory, openTab } = browserOn({});
    const [first, second] = [await openTab(), await openTab()];
    first.goOffline();
    second.goOffline();
    await create(first.vault, "新.md", "新");
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const make = memory.create;
    const creates = vi.spyOn(memory, "create").mockImplementation(async (...args) => {
      await held;
      return make(...args);
    });

    first.goOnline();
    await vi.waitFor(() => expect(creates).toHaveBeenCalledTimes(1));
    second.goOnline();
    await vi.waitFor(() => expect(second.vault.remote.online()).toBe(true));
    // Another change does not wait for the first tab to be done.
    await write(second.vault, "新.md", "新改");
    await vi.waitFor(() => expect(second.vault.remote.syncing()).toBe(true));
    expect(creates).toHaveBeenCalledTimes(1);
    letGo();
    await Promise.all([allSent(first.vault), allSent(second.vault)]);

    expect(creates).toHaveBeenCalledTimes(1);
    expect(await notesOn(memory)).toEqual({ "新.md": "新改" });
  });

  test("a note written again after the tab sending its earlier text closed builds on what was sent", async () => {
    const { memory, openTab } = browserOn({ "a.md": "一" });
    const [first, second] = [await openTab(), await openTab()];
    const { version } = await read(first.vault, "a.md");
    first.goOffline();
    second.goOffline();
    const once = await write(first.vault, "a.md", "一改", version);
    const put = memory.write;
    vi.spyOn(memory, "write").mockImplementationOnce(async (...args) => {
      // The tab closes here: it hears no answer, and keeps nothing more.
      Object.assign(first.state, { loseNextAnswer: true, keepsNothing: true });
      return put(...args);
    });
    first.goOnline();
    await vi.waitFor(async () => expect(await notesOn(memory)).toEqual({ "a.md": "一改" }));
    await vi.waitFor(() => expect(first.vault.remote.syncing()).toBe(false));

    await write(second.vault, "a.md", "一再改", once);
    second.goOnline();
    await allSent(second.vault);

    expect(await notesOn(memory)).toEqual({ "a.md": "一再改" });
  });

  test("a tab stalled while it sends does not keep the others from listing the vault", async () => {
    const { memory, openTab } = browserOn({ "a.md": "一" });
    const [first, second] = [await openTab(), await openTab()];
    first.goOffline();
    second.goOffline();
    await create(first.vault, "新.md", "新");
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const make = memory.create;
    const creates = vi.spyOn(memory, "create").mockImplementation(async (...args) => {
      await held;
      return make(...args);
    });
    first.goOnline();
    await vi.waitFor(() => expect(creates).toHaveBeenCalled());

    second.goOnline();
    expect(await listedIn(second.vault)).toEqual(["a.md", "新.md"]);

    letGo();
    await Promise.all([allSent(first.vault), allSent(second.vault)]);
  });

  test("a change another tab makes while this one finishes sending goes too", async () => {
    const { memory, openTab } = browserOn({});
    const [first, second] = [await openTab(), await openTab()];
    first.goOffline();
    second.goOffline();
    await create(first.vault, "一.md", "一");
    // Holds the file list the first tab asks for once its own note is there.
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const changesSince = memory.changesSince;
    let holding = false;
    vi.spyOn(memory, "changesSince").mockImplementation(async (cursor) => {
      const sent = Object.keys(await notesOn(memory)).length > 0;
      if (sent && first.vault.remote.pending() === 0) {
        holding = true;
        await held;
      }
      return changesSince(cursor);
    });
    first.goOnline();
    await vi.waitFor(() => expect(holding).toBe(true));

    await create(second.vault, "二.md", "二");
    // The second tab closes, never back online.
    await vi.waitFor(() => expect(first.vault.remote.pending()).toBe(1));
    letGo();

    await vi.waitFor(async () =>
      expect(await notesOn(memory)).toEqual({ "一.md": "一", "二.md": "二" }),
    );
  });

  test("a note whose links the server rewrote as it was sent is read again by the other tab", async () => {
    const { memory, openTab } = browserOn({ "a.md": "[[b]]", "b.md": "" });
    const [first, second] = [await openTab(), await openTab()];
    const { version } = await read(first.vault, "a.md");
    first.goOffline();
    second.goOffline();
    await write(first.vault, "a.md", "[[b]] 改", version);
    const held = (await read(second.vault, "a.md")).version;
    await memory.asDevice("phone").move(notePath("b.md"), notePath("c.md"), { links: "rewrite" });

    first.goOnline();
    await allSent(first.vault);
    second.goOnline();
    await allSent(second.vault);

    const now = await read(second.vault, "a.md");
    expect(now.text).toBe("[[c]] 改");
    // Not the version it holds: the note open there is out of date.
    expect(now.version).not.toEqual(held);
  });

  test("a note is moved from the version it was given offline", async () => {
    const { memory, openTab } = browserOn({});
    const tab = await openTab();
    tab.goOffline();
    const made = await create(tab.vault, "新.md", "新");
    tab.goOnline();
    await allSent(tab.vault);

    const moved = await tab.vault.moveFile(notePath("新.md"), notePath("舊.md"), made);

    expect(moved._tag).toBe("Ok");
    expect(await notesOn(memory)).toEqual({ "舊.md": "新" });
  });

  test.each([{ missesNotices: false }, { missesNotices: true }])(
    "a tab still holding the offline version writes on without a conflict (%o)",
    async (options) => {
      const { memory, openTab } = browserOn({ "a.md": "一" });
      const first = await openTab();
      const { version } = await read(first.vault, "a.md");
      const second = await openTab(options);
      first.goOffline();
      second.goOffline();
      await write(first.vault, "a.md", "一改", version);
      const held = (await read(second.vault, "a.md")).version;

      first.goOnline();
      await allSent(first.vault);
      // Offline still, then online.
      const offline = await write(second.vault, "a.md", "二改", held);
      second.goOnline();
      await allSent(second.vault);
      await write(second.vault, "a.md", "三改", offline);

      expect(await notesOn(memory)).toEqual({ "a.md": "三改" });
    },
  );

  test("the notes another tab sent stay in this tab's list, though it cannot reach the server", async () => {
    const { openTab } = browserOn({ "a.md": "一", "b.md": "二" });
    const [first, second] = [await openTab(), await openTab()];
    const gone = (await read(first.vault, "b.md")).version;
    first.goOffline();
    second.goOffline();
    const { version } = await second.vault
      .createNote(notePath("新.md"), "新")
      .then((made) => (made._tag === "Ok" ? { version: made.value } : panic("not created")));
    await first.trash("b.md", gone);
    expect(await listedIn(second.vault)).toEqual(["a.md", "新.md"]);

    first.goOnline();
    await allSent(first.vault);
    await vi.waitFor(() => expect(second.vault.remote.pending()).toBe(0));

    expect(await listedIn(second.vault)).toEqual(["a.md", "新.md"]);
    expect(await second.vault.readVersion(notePath("新.md"))).toMatchObject({ value: version });
  });
});

describe("a conflict copy (衝突副本) of a change waiting", () => {
  /** A tab whose edit of `raw` waits, another device having changed the note meanwhile. */
  const inConflict = async (raw = "a.md") => {
    const browser = browserOn({ [raw]: "一" });
    const tab = await browser.openTab();
    const { version } = await read(tab.vault, raw);
    tab.goOffline();
    await write(tab.vault, raw, "這裡", version);
    await writeElsewhere(browser.memory, raw, "手機");
    return { ...browser, tab };
  };

  test("whose name another device took meanwhile, with another text, goes to the next name", async () => {
    const { memory, tab } = await inConflict();
    // Taken just before this tab's copy arrives, its file list not knowing.
    const make = memory.create;
    vi.spyOn(memory, "create").mockImplementationOnce(async (path, content, options) => {
      await make(path, encodeUtf8("別台的副本"));
      return make(path, content, options);
    });
    tab.goOnline();
    await allSent(tab.vault);

    expect(await notesOn(memory)).toEqual({
      "a.md": "手機",
      [COPY]: "別台的副本",
      [SECOND_COPY]: "這裡",
    });
  });

  test("the server refuses at the top, for want of a folder, stays waiting until it is taken", async () => {
    const { memory, tab } = await inConflict();
    const creates = vi
      .spyOn(memory, "create")
      .mockImplementation(async (path) => err(new FileNotFound(path)));
    tab.goOnline();
    await vi.waitFor(() => expect(creates).toHaveBeenCalled());
    await vi.waitFor(() => expect(tab.vault.remote.syncing()).toBe(false));

    expect(tab.vault.remote.pending()).toBe(1);
    expect(creates).toHaveBeenCalledTimes(1);

    creates.mockRestore();
    await tab.vault.listTree();
    await allSent(tab.vault);
    expect(await notesOn(memory)).toEqual({ "a.md": "手機", [COPY]: "這裡" });
  });

  test("the server took before the tab closed is not made again", async () => {
    const { memory, tab, openTab } = await inConflict();
    const make = memory.create;
    // The tab closes here: it hears no answer, nor does anything after it.
    vi.spyOn(memory, "create").mockImplementationOnce(async (...args) => {
      tab.state.loseNextAnswer = true;
      return make(...args);
    });
    tab.goOnline();
    await vi.waitFor(async () => expect(Object.keys(await notesOn(memory))).toContain(COPY));

    const again = await openTab({ missesNotices: true });
    await allSent(again.vault);

    expect(await notesOn(memory)).toEqual({ "a.md": "手機", [COPY]: "這裡" });
  });
});

test("where IndexedDB cannot be used, each tab keeps its own list in memory", async () => {
  refuseIndexedDb();
  const { memory, openTab } = browserOn({ "a.md": "一" });
  const tab = await openTab();
  const { version } = await read(tab.vault, "a.md");
  tab.goOffline();
  await write(tab.vault, "a.md", "一改", version);
  await create(tab.vault, "新.md", "新");

  expect(tab.vault.remote.pending()).toBe(2);
  expect(await listedIn(tab.vault)).toEqual(["a.md", "新.md"]);
  tab.goOnline();
  await allSent(tab.vault);
  expect(await notesOn(memory)).toEqual({ "a.md": "一改", "新.md": "新" });
});

test("a change the browser would not keep is kept beside another tab's once it does", async () => {
  const { memory, openTab } = browserOn({ "a.md": "一", "b.md": "二" });
  const [first, second] = [await openTab({ missesNotices: true }), await openTab()];
  const { version } = await read(first.vault, "a.md");
  first.goOffline();
  second.goOffline();
  // As when the quota is used up.
  first.state.keepsNothing = true;
  await write(first.vault, "a.md", "一改", version);
  first.state.keepsNothing = false;
  await create(second.vault, "乙.md", "乙");

  await create(first.vault, "甲.md", "甲");

  expect(await listedIn(second.vault)).toEqual(["a.md", "b.md", "乙.md", "甲.md"]);
  second.goOnline();
  await allSent(second.vault);
  expect(await notesOn(memory)).toEqual({
    "a.md": "一改",
    "b.md": "二",
    "甲.md": "甲",
    "乙.md": "乙",
  });
});

test("a list kept by an older Kushi, its changes without IDs, is sent", async () => {
  const { memory, database, openTab } = browserOn({ "a.md": "一" });
  const tab = await openTab();
  const { version } = await read(tab.vault, "a.md");
  tab.goOffline();
  await new Promise((resolve) => {
    const request = indexedDB.open(database);
    request.onsuccess = () => {
      const transaction = request.result.transaction("pending", "readwrite");
      transaction.objectStore("pending").put(
        [
          { type: "write", path: "a.md", text: "一改", base: version.token, token: "offline-1" },
          { type: "createFolder", path: "空" },
          { type: "create", path: "新.md", text: "新", token: "offline-2" },
        ],
        "vault",
      );
      transaction.oncomplete = () => {
        request.result.close();
        resolve(undefined);
      };
    };
  });

  const again = await openTab();
  await allSent(again.vault);

  expect(await notesOn(memory)).toEqual({ "a.md": "一改", "新.md": "新" });
  expect(await listedIn(again.vault)).toEqual(["a.md", "新.md", "空"]);
});
