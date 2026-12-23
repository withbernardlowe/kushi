import { afterEach, describe, expect, test } from "vitest";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { indexedDbThumbnailCache, type ThumbnailCache } from "../adapters/thumbnail-cache.ts";
import { kushiServerAdapter } from "../adapters/kushi-server-vault.ts";
import { memoryCache } from "../adapters/local-cache.ts";
import type { Vault, VaultEntry } from "@kushi/core/core/vault/index.ts";
import {
  createMemoryVault,
  type FileContent,
  type MemoryVault,
} from "@kushi/core/core/vault/memory-vault.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import {
  createMemoryServerVault,
  NoThumbnail,
  ServerFailed,
  type ServerVault,
  ServerUnreachable,
} from "@kushi/core/sync/index.ts";
import { solidPng } from "../editor/view/solid-png.ts";
import { colourOf, thumbnailsShown } from "./thumbnail-testing.ts";
import { comeBack, previewsShown, renderApp, unmountApps } from "./testing.tsx";

/** The IndexedDB databases the tests made, deleted after each test. */
const databases: string[] = [];

afterEach(async () => {
  unmountApps();
  for (const name of databases.splice(0)) {
    await new Promise((resolve) => {
      indexedDB.deleteDatabase(name).onsuccess = resolve;
    });
  }
});

/** The thumbnails a device keeps, in a database of its own: each call is a later visit's. */
const newDevice = (): (() => ThumbnailCache) => {
  const name = `kushi-thumbnails-test-${crypto.randomUUID()}`;
  databases.push(name);
  return () => indexedDbThumbnailCache(name);
};

/**
 * How long a poll waits for a thumbnail to come, go or change. In local mode
 * the first needs a worker started and the image decoded and encoded in it:
 * about 40 ms, but over 1 s on a busy machine, most of it in the worker.
 */
const DRAWN = { timeout: 5000 };

const RED = solidPng(300, 200, [200, 30, 30]);
const BLUE = solidPng(300, 200, [30, 30, 200]);

const vaultOf = (files: Readonly<Record<string, FileContent>>): MemoryVault =>
  createMemoryVault({ name: "筆記庫", files });

const open = (vault: Vault, thumbnailCache?: ThumbnailCache) => {
  unmountApps();
  return renderApp(
    "/",
    fakeVaultSource({ start: { _tag: "Ready", vault } }),
    thumbnailCache === undefined ? {} : { thumbnailCache },
  );
};

const shownFor = (name: string) => thumbnailsShown()[name];
const rowHeights = () =>
  Array.from(
    document.querySelectorAll(".note-list-row"),
    (row) => row.getBoundingClientRect().height,
  );

/** How wide the first line of the note `name` may be: the whole row, unless there is something beside it. */
const widthOf = (name: string) =>
  Array.from(document.querySelectorAll(".note-list-row"))
    .find((row) => row.querySelector(".note-list-name")?.textContent === name)
    ?.querySelector(".note-list-preview")
    ?.getBoundingClientRect().width;

/** `vault`, with the paths whose bytes were read, and how many at once at the most. */
const withCountedReads = (vault: MemoryVault) => {
  const read: string[] = [];
  let going = 0;
  let most = 0;
  const counted: Vault = {
    ...vault,
    readBytes: async (path) => {
      read.push(path);
      going += 1;
      most = Math.max(most, going);
      await new Promise((resolve) => setTimeout(resolve, 5));
      going -= 1;
      return vault.readBytes(path);
    },
  };
  return { vault: counted, read, most: () => most };
};

describe("the thumbnail of a note in the note list (縮圖)", () => {
  test("is of its first image, 44px square, the row as high as the others", async () => {
    await open(
      vaultOf({
        "展場平面圖.md": "入口左邊放大張的。\n\n![[平面圖.png]]\n\n![](附件/燈.png)\n",
        "打包清單.md": "書分三箱裝。\n",
        "平面圖.png": RED,
        "附件/燈.png": BLUE,
      }),
    );
    await expect.poll(() => colourOf(shownFor("展場平面圖")), DRAWN).toBe("red");
    expect(previewsShown()).toEqual({
      展場平面圖: "入口左邊放大張的。",
      打包清單: "書分三箱裝。",
    });
    const box = shownFor("展場平面圖")?.getBoundingClientRect();
    expect([box?.width, box?.height]).toEqual([44, 44]);
    expect(shownFor("打包清單")).toBeUndefined();
    expect(rowHeights()).toEqual([68, 68]);
  });

  test("takes room from the folder, which then shows less of itself", async () => {
    const memory = vaultOf({ "a.png": RED });
    memory.writeOutside("10-magazine/春季刊物/印刷/a.md", "![[a.png]]\n", new Date(2024, 2, 1));
    memory.writeOutside("10-magazine/春季刊物/印刷/b.md", "一\n", new Date(2024, 2, 1));
    await open(memory);
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    const folders = () =>
      Array.from(document.querySelectorAll(".note-list-folder"), (folder) => folder.textContent);
    await expect.poll(folders).toEqual(["… / 春季刊物 / 印刷", "10-magazine / 春季刊物 / 印刷"]);
  });

  test("is not said by a screen reader", async () => {
    await open(vaultOf({ "a.md": "走道。\n![[a.png]]\n", "a.png": RED }));
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    expect(shownFor("a")?.getAttribute("alt")).toBe("");
  });

  test("is not there, nor any room for it, when the image is missing or has none", async () => {
    const memory = vaultOf({
      "慢的.md": "一\n![[慢的.png]]\n",
      "沒有圖.md": "一\n",
      "不存在.md": "一\n![[沒有這張.png]]\n",
      "向量圖.md": "一\n![[圖.svg]]\n",
      "壞掉的.md": "一\n![[壞掉的.png]]\n",
      "慢的.png": BLUE,
      "圖.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
      // A PNG as far as its first bytes tell.
      "壞掉的.png": RED.slice(0, 40),
    });
    const read: string[] = [];
    const slow = Promise.withResolvers<void>();
    await open({
      ...memory,
      readBytes: async (path) => {
        read.push(path);
        if (path === "慢的.png") await slow.promise;
        return memory.readBytes(path);
      },
    });
    await expect
      .poll(() => read.toSorted(), DRAWN)
      .toEqual(["圖.svg", "壞掉的.png", "慢的.png"].toSorted());
    // Two images are read at once, and the slow one is one of them: another
    // has its turn only once what came of each image before it is shown.
    memory.writeOutside("好的.png", RED);
    memory.writeOutside("有圖.md", "一\n![[好的.png]]\n");
    comeBack();
    await expect.poll(() => shownFor("有圖"), DRAWN).toBeDefined();
    const without = ["沒有圖", "不存在", "向量圖", "壞掉的"];
    expect(without.map(shownFor)).toEqual(without.map(() => undefined));
    expect(new Set(without.map(widthOf)).size).toBe(1);
    expect(widthOf("沒有圖")).toBeGreaterThan(widthOf("有圖") ?? Infinity);
    slow.resolve();
  });

  test("is never of an image on the web, which is not asked for", async () => {
    const url = `https://images.kushi.test/${crypto.randomUUID()}.png`;
    await open(
      vaultOf({
        "網路.md": `一\n![](${url})\n`,
        "都有.md": `一\n![](${url})\n![[a.png]]\n`,
        "a.png": RED,
      }),
    );
    await expect.poll(() => colourOf(shownFor("都有")), DRAWN).toBe("red");
    expect(shownFor("網路")).toBeUndefined();
    const asked = performance.getEntriesByType("resource").map((entry) => entry.name);
    expect(asked.filter((name) => name.includes("images.kushi.test"))).toEqual([]);
  });

  test("changes when the image at the path does", async () => {
    const vault = vaultOf({ "a.md": "一\n![[a.png]]\n", "a.png": RED });
    await open(vault);
    await expect.poll(() => colourOf(shownFor("a")), DRAWN).toBe("red");
    vault.writeOutside("a.png", BLUE);
    comeBack();
    await expect.poll(() => colourOf(shownFor("a")), DRAWN).toBe("blue");
  });

  test("changes with the image where files are listed without a version", async () => {
    const memory = vaultOf({ "a.md": "一\n![[a.png]]\n", "a.png": RED });
    const unversioned = (entries: readonly VaultEntry[]): VaultEntry[] =>
      entries.map((entry) => {
        if (entry.kind === "folder") return { ...entry, children: unversioned(entry.children) };
        const { version: _version, ...file } = entry;
        return file;
      });
    await open({
      ...memory,
      listTree: async () => {
        const tree = await memory.listTree();
        return tree._tag === "Ok" ? ok(unversioned(tree.value)) : tree;
      },
    });
    await expect.poll(() => colourOf(shownFor("a")), DRAWN).toBe("red");
    memory.writeOutside("a.png", BLUE);
    comeBack();
    await expect.poll(() => colourOf(shownFor("a")), DRAWN).toBe("blue");
  });

  test("changes when the note's first image does", async () => {
    const vault = vaultOf({ "a.md": "一\n![[a.png]]\n", "a.png": RED, "b.png": BLUE });
    await open(vault);
    await expect.poll(() => colourOf(shownFor("a")), DRAWN).toBe("red");
    vault.writeOutside("a.md", "一\n![[b.png]]\n![[a.png]]\n");
    comeBack();
    await expect.poll(() => colourOf(shownFor("a")), DRAWN).toBe("blue");
    vault.writeOutside("a.md", "一\n");
    comeBack();
    await expect.poll(() => shownFor("a"), DRAWN).toBeUndefined();
  });

  test("comes and goes with the image, the note left as it was", async () => {
    const vault = vaultOf({ "a.md": "一\n![[a.png]]\n" });
    await open(vault);
    await expect.poll(() => previewsShown()["a"]).toBe("一");
    expect(shownFor("a")).toBeUndefined();
    vault.writeOutside("附件/a.png", RED);
    comeBack();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    vault.deleteOutside("附件/a.png");
    comeBack();
    await expect.poll(() => shownFor("a"), DRAWN).toBeUndefined();
  });
});

describe("without a server (本機模式)", () => {
  /** `count` notes, each with an image of its own. */
  const many = (count: number) =>
    vaultOf(
      Object.fromEntries(
        Array.from({ length: count }).flatMap((_, index): [string, FileContent][] => [
          [`${index}.md`, `第 ${index} 篇\n![[${index}.png]]\n`],
          [`${index}.png`, solidPng(10, 10, [index, 200, 0])],
        ]),
      ),
    );

  test("only the images of the notes in view or about to be are read, a few at once", async () => {
    const { vault, read, most } = withCountedReads(many(120));
    await open(vault);
    // By where they are in the list: the notes are not all of one time, so not in the order made.
    const namesShown = () =>
      Array.from(document.querySelectorAll(".note-list-name"), (name) => name.textContent);
    await expect.poll(() => namesShown().length).toBeGreaterThan(0);
    const names = namesShown();
    await expect.poll(() => shownFor(names[0] ?? ""), DRAWN).toBeDefined();
    await expect.poll(() => shownFor(names[8] ?? ""), DRAWN).toBeDefined();
    const list = document.querySelector(".sidebar-body");
    const near = Math.ceil((2 * (list?.clientHeight ?? 0)) / 66) + 1;
    expect(near).toBeLessThan(names.length);
    expect(read.length).toBeLessThanOrEqual(near);
    const last = namesShown().at(-1) ?? "";
    expect(shownFor(last)).toBeUndefined();
    list?.scrollTo(0, list.scrollHeight);
    await expect.poll(() => shownFor(last), DRAWN).toBeDefined();
    expect(most()).toBe(2);
  });

  test("an image is not read again on a later visit, nor for another note that has it", async () => {
    const device = newDevice();
    const { vault, read } = withCountedReads(
      vaultOf({
        "a.md": "一\n![[圖.png]]\n",
        "b.md": "二\n![[圖.png]]\n",
        "c.md": "三\n![[圖.svg]]\n",
        "圖.png": RED,
        "圖.svg": "<svg/>",
      }),
    );
    await open(vault, device());
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    await expect.poll(() => shownFor("b"), DRAWN).toBeDefined();
    await expect.poll(() => read.toSorted()).toEqual(["圖.png", "圖.svg"]);
    await open(vault, device());
    await expect.poll(() => colourOf(shownFor("a")), DRAWN).toBe("red");
    await expect.poll(() => shownFor("b"), DRAWN).toBeDefined();
    expect(read).toHaveLength(2);
  });
});

describe("on a Kushi server", () => {
  /**
   * A device on a server holding `files`, whose thumbnails are of one colour
   * each, by the image's content. `asked`: each thumbnail asked for;
   * `answer`: answers in the server's place, while it gives something.
   */
  const onServer = async (files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>) => {
    const memory = createMemoryServerVault({ files });
    const asked: string[] = [];
    const read: string[] = [];
    const state: { offline: boolean; answer: ServerVault["thumbnail"] | undefined } = {
      offline: false,
      answer: undefined,
    };
    const refused = async () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: () => (state.offline ? refused() : memory.list()),
      changesSince: (cursor) => (state.offline ? refused() : memory.changesSince(cursor)),
      readMany: (paths) => (state.offline ? refused() : memory.readMany(paths)),
      read: (path) => {
        read.push(path);
        return state.offline ? refused() : memory.read(path);
      },
      thumbnail: (path) => {
        asked.push(path);
        return state.offline ? refused() : (state.answer ?? memory.thumbnail)(path);
      },
    };
    const cache = memoryCache();
    const device = newDevice();
    const visit = async () => {
      unmountApps();
      const adapter = kushiServerAdapter("筆記庫", server, { cache, retryEvery: 20 });
      await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", ...adapter } }), {
        thumbnailCache: device(),
      });
      return adapter.vault;
    };
    const replace = async (path: string, content: Uint8Array<ArrayBuffer>) => {
      const before = await memory.read(notePath(path));
      if (before._tag === "Err") return panic(`no ${path} on the server`);
      return memory.write(notePath(path), content, before.value.version);
    };
    const create = (path: string, content: Uint8Array<ArrayBuffer>) =>
      memory.create(notePath(path), content);
    return { asked, read, state, visit, replace, create, make: memory.thumbnail };
  };

  const ONE = { "a.md": "一\n![[a.png]]\n", "a.png": RED };
  const srcOf = (name: string) => shownFor(name)?.getAttribute("src");

  test("the server's thumbnail is asked for once, and is there on a later visit, offline too", async () => {
    const { asked, read, state, visit } = await onServer({
      ...ONE,
      // The same content at another path.
      "b.md": "二\n![[b.png]]\n",
      "b.png": RED,
    });
    await visit();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    await expect.poll(() => shownFor("b"), DRAWN).toBeDefined();
    const first = srcOf("a");
    expect(srcOf("b")).toBe(first);
    // The image itself is not downloaded for it.
    expect(read).toEqual([]);
    const before = asked.length;
    await visit();
    await expect.poll(() => srcOf("a"), DRAWN).toBe(first);
    state.offline = true;
    await visit();
    await expect.poll(() => srcOf("a"), DRAWN).toBe(first);
    expect(asked).toHaveLength(before);
  });

  test("an image another device changes has its new thumbnail, its old one until then", async () => {
    const { visit, replace } = await onServer(ONE);
    await visit();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    const before = srcOf("a");
    await replace("a.png", BLUE);
    await expect.poll(() => srcOf("a"), DRAWN).not.toBe(before);
    expect(srcOf("a")).toBeDefined();
  });

  test("an image changed whose new thumbnail cannot be made now has none, nor any room for it, until it can", async () => {
    const { asked, state, visit, replace } = await onServer({ ...ONE, "b.md": "二\n" });
    await visit();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    const before = srcOf("a");
    const answered = Promise.withResolvers<void>();
    state.answer = async () => {
      await answered.promise;
      return err(new ServerFailed(503));
    };
    await replace("a.png", BLUE);
    await expect.poll(() => asked).toEqual(["a.png", "a.png"]);
    // The old one, while the new one is asked for.
    expect(srcOf("a")).toBe(before);
    answered.resolve();
    await expect.poll(() => shownFor("a"), DRAWN).toBeUndefined();
    expect(previewsShown()).toEqual({ a: "一", b: "二" });
    expect(widthOf("a")).toBe(widthOf("b"));
    state.answer = undefined;
    comeBack();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    expect(srcOf("a")).not.toBe(before);
  });

  test("one never seen is not there offline, and comes once the server is back", async () => {
    const { state, visit } = await onServer(ONE);
    // The connection is lost as the thumbnail is asked for, and stays so.
    state.answer = async () => {
      state.offline = true;
      return err(new ServerUnreachable("offline"));
    };
    const vault = await visit();
    await expect.poll(() => previewsShown()["a"]).toBe("一");
    await expect.poll(vault.remote.online).toBe(false);
    expect(shownFor("a")).toBeUndefined();
    state.answer = undefined;
    state.offline = false;
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
  });

  test("a server that cannot make one now is asked again later, the vault still online", async () => {
    const { asked, state, visit } = await onServer(ONE);
    state.answer = async () => err(new ServerFailed(503));
    const vault = await visit();
    await expect.poll(() => asked).toEqual(["a.png"]);
    expect(vault.remote.online()).toBe(true);
    expect(shownFor("a")).toBeUndefined();
    state.answer = undefined;
    comeBack();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
  });

  test("an image that never has one is not asked for again on a later visit", async () => {
    const { asked, visit } = await onServer({
      ...ONE,
      "b.md": "二\n![[b.svg]]\n",
      "b.svg": "<svg/>",
    });
    await visit();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    await expect.poll(() => asked.toSorted()).toEqual(["a.png", "b.svg"]);
    await visit();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
    expect(shownFor("b")).toBeUndefined();
    expect(asked).toHaveLength(2);
  });

  test("an older server has none, nor any room for it; once it is upgraded they come", async () => {
    const { asked, state, visit } = await onServer({
      ...ONE,
      "b.md": "二\n",
    });
    state.answer = async (path) => err(new NoThumbnail(path));
    await visit();
    await expect.poll(() => asked).toEqual(["a.png"]);
    await expect.poll(() => previewsShown()).toEqual({ a: "一", b: "二" });
    expect(shownFor("a")).toBeUndefined();
    expect(widthOf("a")).toBe(widthOf("b"));
    state.answer = undefined;
    await visit();
    await expect.poll(() => shownFor("a"), DRAWN).toBeDefined();
  });

  test("a thumbnail the browser cannot draw is not there", async () => {
    const slow = ["1", "2", "3", "4", "5"];
    const { asked, state, visit, create, make } = await onServer({
      ...ONE,
      "z.md": "二\n![[z.png]]\n",
      ...Object.fromEntries(
        slow.flatMap((name): [string, string | Uint8Array<ArrayBuffer>][] => [
          [`${name}.md`, `慢\n![[${name}.png]]\n`],
          [`${name}.png`, RED],
        ]),
      ),
    });
    const held = Promise.withResolvers<void>();
    state.answer = async (path) => {
      if (path === "a.png") return ok({ content: new Uint8Array([1, 2, 3]), hash: "0" });
      if (path !== "z.png") await held.promise;
      return make(path);
    };
    await visit();
    await expect
      .poll(() => asked.toSorted())
      .toEqual([...slow.map((name) => `${name}.png`), "a.png"]);
    // Six are asked for at once, five of them slow: another has its turn
    // only once what came of the one that cannot be drawn is shown.
    await create("z.png", BLUE);
    await expect.poll(() => shownFor("z"), DRAWN).toBeDefined();
    expect(shownFor("a")).toBeUndefined();
    held.resolve();
  });
});
