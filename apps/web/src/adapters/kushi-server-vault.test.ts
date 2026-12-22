import { describe, expect, test, vi } from "vitest";
import { FileTooLarge, NoteTooLarge } from "@kushi/core/core/vault/index.ts";
import { describeVaultContract, notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { describeCapabilitiesContract } from "@kushi/core/sync/capabilities-contract.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { openForEditing, saveNote } from "@kushi/core/core/saving/index.ts";
import {
  createMemoryServerVault,
  ServerFailed,
  ServerUnreachable,
  type ServerVault,
  Unauthenticated,
} from "@kushi/core/sync/index.ts";
import { kushiServerAdapter, kushiServerVault } from "./kushi-server-vault.ts";
import { type LocalCache, memoryCache } from "./local-cache.ts";
import type { RemoteVault } from "./remote-vault.ts";

describeVaultContract(async (seed) =>
  kushiServerVault(
    seed.name,
    createMemoryServerVault({ files: seed.files, folders: seed.folders ?? [] }),
  ),
);

describeCapabilitiesContract(async (seed) =>
  kushiServerAdapter(
    seed.name,
    createMemoryServerVault({ files: seed.files, folders: seed.folders ?? [] }),
  ),
);

describe("watching a vault on a Kushi server", () => {
  test("tells of the paths another device changes, and not of what this device wrote", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "一" } });
    const { vault, capabilities } = kushiServerAdapter("筆記", server);
    const told: string[] = [];
    const stop = capabilities.watch?.((path) => told.push(path)) ?? panic("no watch");
    await vi.waitFor(() => expect(server.subscribers()).toBe(1));

    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");
    await vault.writeNote(notePath("a.md"), "二", read.value.version);
    await vault.createNote(notePath("這台寫的.md"), "");
    await server.create(notePath("別台寫的.md"), encodeUtf8(""));

    await vi.waitFor(() => expect(told).toEqual(["別台寫的.md"]));
    stop();
    return undefined;
  });
});

describe("watching a vault while this device moves", () => {
  test("does not tell of this device's own move, nor of the links it rewrote", async () => {
    const server = createMemoryServerVault({
      files: { "舊/a.md": "一", "b.md": "見 [[a]]", "c.md": "見 [[舊/a]]" },
    });
    const { capabilities } = kushiServerAdapter("筆記", server);
    const told: string[] = [];
    const stop = capabilities.watch?.((path) => told.push(path)) ?? panic("no watch");
    await vi.waitFor(() => expect(server.subscribers()).toBe(1));

    const renamed = await (capabilities.renameWithLinks ?? panic("no rename"))(
      notePath("舊/a.md"),
      notePath("新/甲.md"),
    );
    await server.create(notePath("別台寫的.md"), encodeUtf8(""));

    expect(renamed._tag).toBe("Ok");
    await vi.waitFor(() => expect(told).toEqual(["別台寫的.md"]));
    stop();
    return undefined;
  });
});

describe("a note whose links the server rewrote", () => {
  test("listed twice at once, then changed on another device, is still a change outside", async () => {
    const server = createMemoryServerVault({ files: { "想法.md": "", "a.md": "見 [[想法]]" } });
    const { vault, capabilities } = kushiServerAdapter("筆記", server);
    await vault.listTree();
    const rename = capabilities.renameWithLinks ?? panic("no rename");
    await rename(notePath("想法.md"), notePath("靈感.md"));
    await Promise.all([vault.listTree(), vault.listTree()]);
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");
    await server.write(notePath("a.md"), encodeUtf8("在手機寫的"), read.value.version.token);

    const written = await vault.writeNote(notePath("a.md"), "這台寫的", read.value.version);

    expect(written._tag === "Err" && written.error._tag).toBe("ChangedOutside");
    return undefined;
  });
});

describe("a vault whose server no longer knows the cursor", () => {
  test("is listed again from scratch", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "一" } });
    const vault = kushiServerVault("筆記", server);
    await vault.listTree();

    server.forgetCursors();
    await server.create(notePath("b.md"), encodeUtf8(""));
    const tree = await vault.listTree();

    expect(tree._tag === "Ok" ? tree.value.map((node) => node.name) : tree).toEqual([
      "a.md",
      "b.md",
    ]);
  });

  test("keeps the changes waiting to be sent, and sends them, rather than taking them as deleted", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } });
    let reachable = true;
    const offline = () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: async () => (reachable ? memory.list() : offline()),
      changesSince: async (cursor) => (reachable ? memory.changesSince(cursor) : offline()),
      write: async (path, content, expected) =>
        reachable ? memory.write(path, content, expected) : offline(),
      create: async (path, content) => (reachable ? memory.create(path, content) : offline()),
    };
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("筆記", server, { events });
    await vault.listTree();
    const a = await vault.readNote(notePath("a.md"));
    if (a._tag === "Err") return panic("a.md is not readable");

    reachable = false;
    await vault.writeNote(notePath("a.md"), "二", a.value.version);
    await vault.createNote(notePath("新.md"), "這台寫的");
    memory.forgetCursors();
    reachable = true;
    events.dispatchEvent(new Event("online"));
    const tree = await vault.listTree();

    expect(tree._tag === "Ok" ? tree.value.map((node) => node.name) : tree).toEqual([
      "a.md",
      "新.md",
    ]);
    const textOnServer = async (raw: string) => {
      const read = await memory.read(notePath(raw));
      return read._tag === "Ok" ? new TextDecoder().decode(read.value.content) : read;
    };
    await vi.waitFor(async () => {
      expect([await textOnServer("a.md"), await textOnServer("新.md")]).toEqual(["二", "這台寫的"]);
    });
    return undefined;
  });

  test("is watched again from a new listing", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "一" } });
    const { capabilities } = kushiServerAdapter("筆記", server, { reconnectWait: async () => {} });
    const told: string[] = [];
    const stop = capabilities.watch?.((path) => told.push(path)) ?? panic("no watch");
    await vi.waitFor(() => expect(server.subscribers()).toBe(1));

    server.forgetCursors();
    await vi.waitFor(() => expect(server.subscribers()).toBe(1));
    await server.create(notePath("b.md"), encodeUtf8(""));

    await vi.waitFor(() => expect(told).toContain("b.md"));
    stop();
    return undefined;
  });
});

describe("the capabilities of a vault on a Kushi server", () => {
  test("include the server's search and history", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "今天天氣很好" } });
    const { capabilities } = kushiServerAdapter("筆記", server);

    const found = await (capabilities.search ?? panic("no search"))("天氣");
    const versions = await (capabilities.history ?? panic("no history")).list(notePath("a.md"));

    expect(found).toEqual(
      expect.objectContaining({ _tag: "Ok", value: [expect.objectContaining({ path: "a.md" })] }),
    );
    expect(versions._tag).toBe("Ok");
  });
});

describe("an edit waiting to be sent to a Kushi server", () => {
  test("stays waiting while the server no longer accepts the sign-in", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一", "b.md": "乙" } });
    let reachable = true;
    let signedIn = true;
    let refused = 0;
    const server: ServerVault = {
      ...memory,
      list: async () => (reachable ? memory.list() : err(new ServerUnreachable("offline"))),
      write: async (path, content, expected) =>
        !reachable
          ? err(new ServerUnreachable("offline"))
          : signedIn
            ? memory.write(path, content, expected)
            : ((refused += 1), err(new Unauthenticated())),
    };
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("筆記", server, { events });
    await vault.listTree();
    const a = await vault.readNote(notePath("a.md"));
    const b = await vault.readNote(notePath("b.md"));
    if (a._tag === "Err" || b._tag === "Err") return panic("a.md and b.md are not readable");

    reachable = false;
    await vault.writeNote(notePath("a.md"), "二", a.value.version);
    signedIn = false;
    reachable = true;
    events.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(refused).toBe(1));
    signedIn = true;
    await vault.writeNote(notePath("b.md"), "丙", b.value.version);

    await vi.waitFor(async () => {
      const read = await memory.read(notePath("a.md"));
      expect(read._tag === "Ok" ? new TextDecoder().decode(read.value.content) : read).toBe("二");
    });
    return undefined;
  });
});

describe("a note over the size limit of a Kushi server", () => {
  const limits = { attachment: 1_000, note: 30, unhashedUpload: 1_000 };
  const tooLarge = "一".repeat(11);

  test("is refused as too large, with the limit, and not written", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } }, { limits });
    const { vault } = kushiServerAdapter("筆記", memory, { limits });
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");

    const written = await vault.writeNote(notePath("a.md"), tooLarge, read.value.version);

    expect(written).toEqual(err(new NoteTooLarge(notePath("a.md"), 30)));
    return undefined;
  });

  test("is refused while the server cannot be reached too, rather than left waiting", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } }, { limits });
    let reachable = true;
    const server: ServerVault = {
      ...memory,
      list: async () => (reachable ? memory.list() : err(new ServerUnreachable("offline"))),
      write: async (path, content, expected) =>
        reachable ? memory.write(path, content, expected) : err(new ServerUnreachable("offline")),
    };
    const { vault } = kushiServerAdapter("筆記", server, { limits, events: new EventTarget() });
    await vault.listTree();
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");

    reachable = false;
    const written = await vault.writeNote(notePath("a.md"), tooLarge, read.value.version);

    expect(written).toEqual(err(new NoteTooLarge(notePath("a.md"), 30)));
    expect(vault.remote.pending()).toBe(0);
    return undefined;
  });
});

describe("creating a file on a Kushi server", () => {
  test("a file the server takes as too large is refused as too large, with the limit", async () => {
    const limits = { attachment: 3, note: 3, unhashedUpload: 3 };
    const { vault } = kushiServerAdapter(
      "筆記",
      createMemoryServerVault({ files: {} }, { limits }),
    );

    const created = await vault.createFile(notePath("大.png"), new Uint8Array([1, 2, 3, 4]));

    expect(created).toEqual(err(new FileTooLarge(notePath("大.png"), 3)));
    expect(vault.remote.online()).toBe(true);
  });

  test("a server that fails on the file fails only that file, without asking the server again", async () => {
    const memory = createMemoryServerVault({ files: {} });
    const asked: string[] = [];
    const server: ServerVault = {
      ...memory,
      create: async () => err(new ServerFailed(500)),
      apiVersion: async () => {
        asked.push("apiVersion");
        return memory.apiVersion();
      },
    };
    const { vault } = kushiServerAdapter("筆記", server, { events: new EventTarget() });
    await vault.listTree();

    const created = await vault.createFile(notePath("圖.png"), new Uint8Array([0xff]));

    expect(created._tag).toBe("Err");
    expect(vault.remote.online()).toBe(true);
    expect(asked).toEqual([]);
  });

  test("a server that cannot be reached takes the vault offline", async () => {
    const memory = createMemoryServerVault({ files: {} });
    const server: ServerVault = {
      ...memory,
      create: async () => err(new ServerUnreachable("offline")),
      apiVersion: async () => err(new ServerUnreachable("offline")),
    };
    const { vault } = kushiServerAdapter("筆記", server, { events: new EventTarget() });
    await vault.listTree();

    const created = await vault.createFile(notePath("圖.png"), new Uint8Array([0xff]));

    expect(created._tag).toBe("Err");
    expect(vault.remote.online()).toBe(false);
  });
});

describe("a conflict copy made on a Kushi server", () => {
  const AT = new Date(2026, 11, 10, 9, 5);
  const COPY = "a（Kushi 衝突 12-10 09.05）.md";

  /** The problems the server's activity log holds, newest first. */
  const problemsOn = async (server: ServerVault) => {
    const read = await server.activity({ problems: true });
    return read._tag === "Ok" ? read.value.entries.map((entry) => entry.event) : read;
  };

  test("by the waiting list, for an edit made offline that the server changed meanwhile, is logged as one", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } });
    let reachable = false;
    const offline = async () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: async () => (reachable ? memory.list() : offline()),
      write: async (...args) => (reachable ? memory.write(...args) : offline()),
      apiVersion: async () => (reachable ? memory.apiVersion() : offline()),
    };
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("筆記", server, { events, now: () => AT });
    reachable = true;
    await vault.listTree();
    const a = await vault.readNote(notePath("a.md"));
    if (a._tag === "Err") return panic("a.md is not readable");
    reachable = false;
    await vault.writeNote(notePath("a.md"), "這裡", a.value.version);
    const phone = memory.asDevice("phone");
    const listed = await phone.list();
    const version = listed._tag === "Ok" ? listed.value.entries[0] : undefined;
    await phone.write(
      notePath("a.md"),
      encodeUtf8("手機"),
      version?.kind === "file" ? version.version : "",
    );

    reachable = true;
    events.dispatchEvent(new Event("online"));

    await vi.waitFor(async () =>
      expect(await problemsOn(memory)).toEqual([
        { type: "conflictCopy", path: COPY, from: "a.md" },
      ]),
    );
    return undefined;
  });

  test("by the editor, for a note changed elsewhere since it was opened, is logged as one", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } });
    const { vault } = kushiServerAdapter("筆記", memory, { events: new EventTarget() });
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");
    const opened = openForEditing(notePath("a.md"), read.value).saved;
    const phone = memory.asDevice("phone");
    const listed = await phone.list();
    const version = listed._tag === "Ok" ? listed.value.entries[0] : undefined;
    await phone.write(
      notePath("a.md"),
      encodeUtf8("手機"),
      version?.kind === "file" ? version.version : "",
    );

    const saved = await saveNote(vault, opened, "這裡", AT);

    expect(saved._tag === "Ok" ? saved.value._tag : saved).toBe("KeptBoth");
    expect(await problemsOn(memory)).toEqual([{ type: "conflictCopy", path: COPY, from: "a.md" }]);
    return undefined;
  });
});

describe("a report (回報) to the activity log of a vault on a Kushi server", () => {
  test("made while the server cannot be reached is sent once it can, once", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } });
    let reachable = true;
    const offline = async () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: async () => (reachable ? memory.list() : offline()),
      changesSince: async (cursor) => (reachable ? memory.changesSince(cursor) : offline()),
      apiVersion: async () => (reachable ? memory.apiVersion() : offline()),
      report: async (reports) => (reachable ? memory.report(reports) : offline()),
    };
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("筆記", server, { events });
    await vault.listTree();

    reachable = false;
    vault.remote.report?.({ type: "imported", imported: 3, notImported: 0, failed: [] });
    await vault.listTree();
    reachable = true;
    events.dispatchEvent(new Event("online"));

    await vi.waitFor(async () => {
      const page = await memory.activity();
      if (page._tag === "Err") return panic("the activity log reads", page.error);
      expect(page.value.entries.map((entry) => entry.event)).toEqual([
        { type: "imported", imported: 3, notImported: 0, failed: [] },
      ]);
      return undefined;
    });
    await vault.listTree();
    const again = await memory.activity();
    expect(again._tag === "Ok" ? again.value.entries.length : again).toBe(1);
    return undefined;
  });
});

describe("a change waiting that the server will not take (送不出去的修改)", () => {
  // The server takes notes of 30 bytes at most; this device does not know it.
  const limits = { attachment: 1_000, note: 30, unhashedUpload: 1_000 };
  const tooLarge = "一".repeat(11);

  /** What the server's activity log holds of `path`'s reports, oldest first. */
  const reportsOn = async (server: ServerVault) => {
    const read = await server.activity();
    if (read._tag === "Err") return read;
    return read.value.entries
      .map((entry) => entry.event)
      .filter((event) => event.type === "unsynced" || event.type === "resolved")
      .toReversed();
  };

  /** A server that `reachable` takes off the network and back, reports included. */
  const flaky = (memory: ServerVault) => {
    const state = { reachable: true, reports: true };
    const offline = async () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: async () => (state.reachable ? memory.list() : offline()),
      changesSince: async (cursor) => (state.reachable ? memory.changesSince(cursor) : offline()),
      write: async (...args) => (state.reachable ? memory.write(...args) : offline()),
      create: async (...args) => (state.reachable ? memory.create(...args) : offline()),
      apiVersion: async () => (state.reachable ? memory.apiVersion() : offline()),
      report: async (reports) =>
        state.reachable && state.reports ? memory.report(reports) : offline(),
    };
    return { server, state };
  };

  /** Writes `text` into `a.md` offline, so it waits, and comes back online. */
  const writeOffline = async (
    vault: RemoteVault,
    state: { reachable: boolean },
    events: EventTarget,
    text: string,
  ) => {
    await vault.listTree();
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");
    state.reachable = false;
    const written = await vault.writeNote(notePath("a.md"), text, read.value.version);
    if (written._tag === "Err") return panic("a.md was not written");
    state.reachable = true;
    events.dispatchEvent(new Event("online"));
    return written.value;
  };

  test("too large is reported once, when it starts", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } }, { limits });
    const { server, state } = flaky(memory);
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("筆記", server, { events });

    await writeOffline(vault, state, events, tooLarge);
    await vi.waitFor(async () => expect(await reportsOn(memory)).toHaveLength(1));
    await vault.listTree();
    await vault.createNote(notePath("b.md"), "乙");

    expect(await reportsOn(memory)).toEqual([
      {
        type: "unsynced",
        path: "a.md",
        reason: { _tag: "TooLarge", size: 33, limit: 30 },
      },
    ]);
    const problems = await memory.activity({ problems: true });
    expect(problems._tag === "Ok" ? problems.value.problems : problems).toBe(1);
    return undefined;
  });

  test("once sent after all, is reported resolved", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } }, { limits });
    const { server, state } = flaky(memory);
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("筆記", server, { events });
    const waiting = await writeOffline(vault, state, events, tooLarge);
    await vi.waitFor(async () => expect(await reportsOn(memory)).toHaveLength(1));

    await vault.writeNote(notePath("a.md"), "短", waiting);

    await vi.waitFor(async () =>
      expect(await reportsOn(memory)).toEqual([
        { type: "unsynced", path: "a.md", reason: { _tag: "TooLarge", size: 33, limit: 30 } },
        { type: "resolved", path: "a.md", how: "synced" },
      ]),
    );
    expect(vault.remote.pending()).toBe(0);
    return undefined;
  });

  test("is reported once the server can be reached, when it could not be then", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } }, { limits });
    const { server, state } = flaky(memory);
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("筆記", server, { events });
    state.reports = false;
    await writeOffline(vault, state, events, tooLarge);
    await vi.waitFor(async () => {
      await vault.listTree();
      expect(vault.remote.pending()).toBe(1);
    });
    expect(await reportsOn(memory)).toEqual([]);

    state.reports = true;
    state.reachable = false;
    await vault.listTree();
    state.reachable = true;
    events.dispatchEvent(new Event("online"));

    await vi.waitFor(async () =>
      expect(await reportsOn(memory)).toEqual([
        { type: "unsynced", path: "a.md", reason: { _tag: "TooLarge", size: 33, limit: 30 } },
      ]),
    );
    return undefined;
  });

  test("is not reported again once the page is loaded again", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } }, { limits });
    const { server, state } = flaky(memory);
    const cache = memoryCache();
    const events = new EventTarget();
    const before = kushiServerAdapter("筆記", server, { events, cache }).vault;
    await writeOffline(before, state, events, tooLarge);
    await vi.waitFor(async () => expect(await reportsOn(memory)).toHaveLength(1));

    const { vault } = kushiServerAdapter("筆記", server, { events: new EventTarget(), cache });
    await vault.listTree();
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");
    const larger = await vault.writeNote(notePath("a.md"), "一".repeat(12), read.value.version);
    if (larger._tag === "Err") return panic("a.md was not written");
    await vault.listTree();

    expect(vault.remote.pending()).toBe(1);
    expect(await reportsOn(memory)).toEqual([
      { type: "unsynced", path: "a.md", reason: { _tag: "TooLarge", size: 33, limit: 30 } },
    ]);
    await vault.writeNote(notePath("a.md"), "短", larger.value);
    await vi.waitFor(async () => expect(await reportsOn(memory)).toHaveLength(2));
    return undefined;
  });
});

/** Each file `vault` lists at the top, with its modification time. */
const timesIn = async (vault: RemoteVault): Promise<Record<string, number | undefined>> => {
  const tree = await vault.listTree();
  if (tree._tag === "Err") return panic("the vault cannot be listed", tree.error);
  return Object.fromEntries(
    tree.value.flatMap((entry) => (entry.kind === "file" ? [[entry.path, entry.modifiedAt]] : [])),
  );
};

describe("the modification times (修改時間) in the file list", () => {
  /** A server that can be cut off, its clock set by the test. */
  const serverAt = (files: Record<string, string>) => {
    const state = { time: 1000, reachable: true, lists: 0 };
    const memory = createMemoryServerVault({ files }, { now: () => state.time });
    const cutOff = () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: async () => {
        state.lists += 1;
        return state.reachable ? memory.list() : cutOff();
      },
      changesSince: async (cursor) => (state.reachable ? memory.changesSince(cursor) : cutOff()),
      write: async (path, content, expected) =>
        state.reachable ? memory.write(path, content, expected) : cutOff(),
      create: async (path, content) => (state.reachable ? memory.create(path, content) : cutOff()),
    };
    return { state, memory, server };
  };

  /** The listing `cache` holds, as kept before the server gave modification times. */
  const forgetTimes = async (cache: LocalCache) => {
    const listing = (await cache.readListing()) ?? panic("nothing cached");
    await cache.writeListing({
      ...listing,
      entries: listing.entries.map((entry) =>
        entry.kind === "file"
          ? { kind: "file", path: entry.path, version: entry.version, hash: entry.hash }
          : entry,
      ),
    });
  };

  const open = (server: ServerVault, cache: LocalCache, time: number) =>
    kushiServerAdapter("筆記", server, {
      cache,
      events: new EventTarget(),
      now: () => new Date(time),
    }).vault;

  test("are the last ones known while the server cannot be reached, after the page loads again too", async () => {
    const { state, server } = serverAt({ "a.md": "一" });
    const cache = memoryCache();
    await open(server, cache, 0).listTree();

    state.reachable = false;

    expect(await timesIn(open(server, cache, 5000))).toEqual({ "a.md": 1000 });
  });

  test("a note written or created comes with the time the server gave it, whatever this device's clock", async () => {
    const { state, server } = serverAt({ "a.md": "一" });
    const vault = open(server, memoryCache(), 5);
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");
    state.time = 2000;

    expect(await vault.writeNote(notePath("a.md"), "一改", read.value.version)).toMatchObject({
      value: { modifiedAt: 2000 },
    });
    expect(await vault.createNote(notePath("b.md"), "二")).toMatchObject({
      value: { modifiedAt: 2000 },
    });
    return undefined;
  });

  test("of a note written or created offline is when it was, until the server gives its own", async () => {
    const { state, server } = serverAt({ "a.md": "一", "b.md": "二" });
    const cache = memoryCache();
    const vault = open(server, cache, 5000);
    await vault.listTree();
    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");

    state.reachable = false;
    await vault.writeNote(notePath("a.md"), "改", read.value.version);
    await vault.createNote(notePath("新.md"), "");

    const offline = { "a.md": 5000, "b.md": 1000, "新.md": 5000 };
    expect(await timesIn(vault)).toEqual(offline);
    const reloaded = open(server, cache, 7000);
    expect(await timesIn(reloaded)).toEqual(offline);

    state.reachable = true;
    state.time = 9000;
    await reloaded.listTree();
    await vi.waitFor(async () =>
      expect(await timesIn(reloaded)).toEqual({ "a.md": 9000, "b.md": 1000, "新.md": 9000 }),
    );
    return undefined;
  });

  test("missing from a list kept before the server gave them are asked for", async () => {
    const { server } = serverAt({ "a.md": "一" });
    const cache = memoryCache();
    await open(server, cache, 0).listTree();
    await forgetTimes(cache);

    expect(await timesIn(open(server, cache, 0))).toEqual({ "a.md": 1000 });
  });

  test("a server that does not keep them is asked once, not each time", async () => {
    const { state, server } = serverAt({ "a.md": "一" });
    const old: ServerVault = {
      ...server,
      list: async () => {
        const listing = await server.list();
        if (listing._tag === "Err") return listing;
        return ok({
          ...listing.value,
          entries: listing.value.entries.map((entry) =>
            entry.kind === "file"
              ? { kind: "file", path: entry.path, version: entry.version, hash: entry.hash }
              : entry,
          ),
        });
      },
    };
    const cache = memoryCache();
    await open(old, cache, 0).listTree();
    state.lists = 0;

    const vault = open(old, cache, 0);
    expect(await timesIn(vault)).toEqual({ "a.md": undefined });
    await vault.listTree();

    expect(state.lists).toBe(1);
  });
});
