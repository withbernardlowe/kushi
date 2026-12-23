// The tasks file (任務庫) changed in several tabs of one browser, which share
// the pending list (待送清單): nothing any of them changed is lost, whichever
// closes, crashes or comes back first, and none makes a conflict copy.
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  addTask,
  emptyTasksFile,
  parseTasksFile,
  taskStorePath,
  writeTasksFile,
} from "@kushi/core/core/tasks/index.ts";
import type { FileVersion } from "@kushi/core/core/vault/index.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  createMemoryServerVault,
  ServerUnreachable,
  type ServerVault,
} from "@kushi/core/sync/index.ts";
import { kushiServerAdapter } from "./kushi-server-vault.ts";
import { indexedDbCache, type LocalCache } from "./local-cache.ts";

const TASKS = notePath(taskStorePath);

/** `text`, a tasks file's (none when undefined), with a task added, whose ID is its title. */
const adding = (text: string | undefined, title: string): string => {
  const parsed = text === undefined ? undefined : parseTasksFile(text);
  if (parsed?._tag === "Err") return panic("not a tasks file", parsed.error);
  return writeTasksFile(
    addTask(
      parsed?.value ?? emptyTasksFile,
      { id: title, title, day: null },
      { at: new Date("2026-12-23T09:00:00.000Z"), changeId: `c-${title}` },
    ),
  );
};
const titles = (text: string): string[] => {
  const parsed = parseTasksFile(text);
  if (parsed._tag === "Err") return panic("not a tasks file", parsed.error);
  return parsed.value.tasks.map(({ title }) => title).toSorted();
};
const HOTEL = adding(undefined, "訂旅館");

const databases: string[] = [];
afterEach(async () => {
  await Promise.all(
    databases.splice(0).map(
      (name) =>
        new Promise((resolve) => {
          indexedDB.deleteDatabase(name).onsuccess = resolve;
        }),
    ),
  );
});

/** A server holding `files`, and the tabs of one browser on it. */
const browserOn = (files: Record<string, string>) => {
  const memory = createMemoryServerVault({ files });
  const database = `tasks-tabs-test-${crypto.randomUUID()}`;
  databases.push(database);

  const openTab = async (from: "online" | "offline" = "online") => {
    const state: {
      reachable: boolean;
      gone: boolean;
      keepsNothing: boolean;
      /** Done once, before the server takes the next write. */
      beforeWrite: (() => Promise<unknown>) | undefined;
      /** The tab crashes once the server took this many more writes or creates; 0: it does not. */
      crashAfter: number;
    } = {
      reachable: from === "online",
      gone: false,
      keepsNothing: false,
      beforeWrite: undefined,
      crashAfter: 0,
    };
    const events = new EventTarget();
    /** The tab ends: it reaches nothing more, keeps nothing more, and lets go of its lock. */
    const crash = () => {
      state.gone = true;
      state.reachable = false;
    };
    const cutOff = () => err(new ServerUnreachable("offline"));
    const guarded =
      <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
      async (...args: A) => {
        if (!state.reachable) return cutOff();
        const answer = await call(...args);
        return state.reachable ? answer : cutOff();
      };
    const taking = <A extends unknown[], T extends { readonly _tag: string }>(
      call: (...args: A) => Promise<T>,
    ) =>
      guarded(async (...args: A) => {
        const before = state.beforeWrite;
        state.beforeWrite = undefined;
        await before?.();
        const answer = await call(...args);
        if (answer._tag === "Ok" && state.crashAfter > 0) {
          state.crashAfter -= 1;
          if (state.crashAfter === 0) crash();
        }
        return answer;
      });
    const server: ServerVault = {
      ...memory,
      list: guarded(memory.list),
      changesSince: guarded(memory.changesSince),
      read: guarded(memory.read),
      readMany: guarded(memory.readMany),
      write: taking(memory.write),
      create: taking(memory.create),
      createFolder: guarded(memory.createFolder),
      deleteFile: guarded(memory.deleteFile),
      deleteFolder: guarded(memory.deleteFolder),
      report: guarded(memory.report),
    };
    const own = indexedDbCache(database, "vault");
    const cache: LocalCache = {
      ...own,
      updatePending: async (change) =>
        state.gone || state.keepsNothing ? undefined : own.updatePending(change),
      writeNotes: async (notes) => (state.gone ? undefined : own.writeNotes(notes)),
      writeListing: async (listing) => (state.gone ? undefined : own.writeListing(listing)),
    };
    const { vault, capabilities } = kushiServerAdapter("筆記", server, {
      cache,
      events,
      now: () => new Date(2026, 11, 23, 9, 5),
    });
    const told: string[] = [];
    capabilities.watch?.((path) => told.push(path));
    await vault.listTree();

    /** The tasks file as the app in this tab last read or wrote it. */
    let held: { readonly text: string | undefined; readonly version: FileVersion | undefined };
    const read = async () => {
      const file = await vault.readNote(TASKS);
      if (file._tag === "Err" && file.error._tag !== "FileNotFound") {
        return panic("the tasks file is not readable", file.error);
      }
      held = file._tag === "Ok" ? file.value : { text: undefined, version: undefined };
      return held.text ?? panic("no tasks file here");
    };
    /** Adds a task as the app does: over what it holds, and read again where that is refused. */
    const add = async (title: string): Promise<number> => {
      for (let refused = 0; refused < 9; refused += 1) {
        const next = adding(held.text, title);
        const written = await (held.version === undefined
          ? vault.createNote(TASKS, next)
          : vault.writeNote(TASKS, next, held.version));
        if (written._tag === "Ok") {
          held = { text: next, version: written.value };
          return refused;
        }
        const { _tag } = written.error;
        if (_tag !== "ChangedOutside" && _tag !== "AlreadyExists") {
          return panic("not written", written.error);
        }
        await read();
      }
      return panic("refused each time");
    };
    held = { text: undefined, version: undefined };
    if (files[TASKS] !== undefined) await read();
    return {
      vault,
      capabilities,
      told,
      state,
      crash,
      read,
      add,
      goOffline: () => {
        state.reachable = false;
        events.dispatchEvent(new Event("offline"));
      },
      comeBack: () => {
        state.reachable = true;
        events.dispatchEvent(new Event("online"));
      },
      allSent: () =>
        vi.waitFor(() => {
          expect(vault.remote.online()).toBe(true);
          expect(vault.remote.pending()).toBe(0);
          expect(vault.remote.syncing()).toBe(false);
        }),
    };
  };

  const phone = memory.asDevice("phone");
  const textThere = async (path = TASKS) => {
    const file = await phone.read(path);
    return file._tag === "Ok" ? new TextDecoder().decode(file.value.content) : file.error._tag;
  };
  /** Another device adds a task on the server. */
  const addThere = async (title: string) => {
    const file = await phone.read(TASKS);
    const written =
      file._tag === "Ok"
        ? await phone.write(TASKS, encodeUtf8(adding(await textThere(), title)), file.value.version)
        : await phone.create(TASKS, encodeUtf8(adding(undefined, title)));
    if (written._tag === "Err") panic("the other device did not write", written.error);
  };
  const filesThere = async () => {
    const listing = await phone.list();
    if (listing._tag === "Err") return panic("not listed", listing.error);
    return listing.value.entries.flatMap(({ kind, path }) => (kind === "file" ? [path] : []));
  };
  return { memory, database, phone, openTab, textThere, addThere, filesThere };
};

/** Two tabs that both read the tasks file, if any, and then lost the server. */
const openTwo = async (files: Record<string, string> = { [TASKS]: HOTEL }) => {
  const browser = browserOn(files);
  const [a, b] = [await browser.openTab(), await browser.openTab()];
  a.goOffline();
  b.goOffline();
  return { ...browser, a, b };
};

describe("tasks added offline in two tabs", () => {
  test("wait in one file with both, and the tab left open sends it when the other closes", async () => {
    const { a, b, addThere, textThere, filesThere } = await openTwo();
    await a.add("買票");
    // Not having seen the first: it is refused once, and goes on from what waits.
    expect(await b.add("打包")).toBe(1);
    await addThere("換錢");
    a.crash();
    b.comeBack();
    await b.allSent();

    expect(titles(await textThere())).toEqual(["打包", "換錢", "訂旅館", "買票"].toSorted());
    expect(await filesThere()).toEqual([TASKS]);
    await vi.waitFor(() => expect(b.told).toContain(TASKS));
    expect(await b.read()).toBe(await textThere());
  });

  test("are both sent when both tabs stay open, and both read what was merged", async () => {
    const { a, b, addThere, textThere, filesThere } = await openTwo();
    await a.add("買票");
    await b.add("打包");
    await addThere("換錢");
    a.told.length = 0;
    b.told.length = 0;
    a.comeBack();
    b.comeBack();
    await Promise.all([a.allSent(), b.allSent()]);

    expect(titles(await textThere())).toEqual(["打包", "換錢", "訂旅館", "買票"].toSorted());
    expect(await filesThere()).toEqual([TASKS]);
    for (const tab of [a, b]) {
      await vi.waitFor(() => expect(tab.told).toContain(TASKS));
      expect(await tab.read()).toBe(await textThere());
    }
  });

  test("where there was no file yet are in the one file made", async () => {
    const { a, b, addThere, textThere, filesThere } = await openTwo({});
    await a.add("買票");
    await b.add("打包");
    await addThere("換錢");
    a.comeBack();
    await a.allSent();
    expect(titles(await textThere())).toEqual(["打包", "換錢", "買票"].toSorted());
    expect(await filesThere()).toEqual([TASKS]);
    // The other tab, still cut off, has the merged file too.
    await vi.waitFor(async () => expect(await b.read()).toBe(await textThere()));
  });

  test("in one the browser keeps nothing for are not written over by the other's, nor write over them", async () => {
    const { a, b, textThere } = await openTwo();
    await a.add("買票");
    await b.read();
    // Both change the same change waiting; only one can keep it.
    b.state.keepsNothing = true;
    await b.add("打包");
    await a.add("換錢");
    b.state.keepsNothing = false;
    b.comeBack();
    await b.allSent();
    expect(titles(await textThere())).toEqual(["打包", "換錢", "訂旅館", "買票"].toSorted());
  });
});

describe("tasks being sent by one tab", () => {
  test("and merged, while the other adds one: it does not take back what was merged", async () => {
    const { a, b, addThere, textThere, filesThere } = await openTwo();
    await a.add("買票");
    await b.read();
    await addThere("換錢");
    // The first write finds the file changed; the second is what was merged.
    a.state.beforeWrite = async () => {
      a.state.beforeWrite = async () => {
        expect(await b.add("打包")).toBe(0);
      };
    };
    a.comeBack();
    await a.allSent();
    expect(titles(await textThere())).toEqual(["打包", "換錢", "訂旅館", "買票"].toSorted());
    expect(await filesThere()).toEqual([TASKS]);
  });

  test("that crashes once the server took what it merged are not lost, nor sent twice", async () => {
    const { a, b, addThere, textThere, filesThere } = await openTwo();
    await a.add("買票");
    await b.read();
    await addThere("換錢");
    a.state.crashAfter = 1;
    a.comeBack();
    await vi.waitFor(() => expect(a.state.gone).toBe(true));
    await vi.waitFor(() => expect(a.vault.remote.syncing()).toBe(false));
    const merged = await textThere();
    expect(titles(merged)).toEqual(["換錢", "訂旅館", "買票"].toSorted());

    expect(await b.add("打包")).toBe(0);
    b.comeBack();
    await b.allSent();
    expect(titles(await textThere())).toEqual(["打包", "換錢", "訂旅館", "買票"].toSorted());
    expect(await filesThere()).toEqual([TASKS]);
    expect(await b.read()).toBe(await textThere());
  });
});
