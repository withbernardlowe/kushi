import { describe, expect, test, vi } from "vitest";
import type { ImportPlan, PlannedFile } from "@kushi/core/core/import/index.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import type { Notice } from "../notice/notices.ts";
import { kushiServerAdapter, kushiServerVault } from "../../adapters/kushi-server-vault.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import {
  createMemoryServerVault,
  type MemoryServerVault,
  ServerUnreachable,
  type ServerVault,
  type SizeLimits,
} from "@kushi/core/sync/index.ts";
import type { DroppedEntry } from "../../adapters/dropped-entries.ts";
import { droppedFile, droppedFolder } from "../drop-testing.ts";
import { type ImportDone, importInto, importNotice, readDrop } from "./importing.ts";

const planned = (to: string, size = 10): PlannedFile => ({ from: to, to: notePath(to), size });

const planOf = (files: readonly PlannedFile[]): ImportPlan => ({
  folders: [],
  files,
  renamed: [],
  skipped: [],
  excluded: [],
  unnamable: [],
});

/** An import of `written`, `tooLarge` (with their limits) and `failed` for other reasons. */
const done = (
  written: readonly PlannedFile[],
  tooLarge: readonly { readonly file: PlannedFile; readonly limit: number }[],
  failed: readonly PlannedFile[] = [],
): ImportDone => ({
  plan: planOf([...written, ...tooLarge.map((each) => each.file), ...failed]),
  outcome: { written, failed: [...tooLarge.map((each) => each.file), ...failed] },
  tooLarge,
});

const shown = (notice: Notice) => ({
  tone: notice.tone,
  text: notice.text,
  lines: notice.lines,
  actions: notice.actions?.map((action) => action.label),
});

const MB = 1_000_000;

describe("the notice that says how an import went", () => {
  test("lists the files too large to import, with their sizes, under the limit they are over", () => {
    const notice = importNotice(
      done(
        [planned("研討會資料/a.md"), planned("研討會資料/圖.png")],
        [
          { file: planned("研討會資料/講座錄影.mp4", 120 * MB), limit: 100 * MB },
          { file: planned("研討會資料/原始素材.zip", 340 * MB), limit: 100 * MB },
        ],
      ),
      "專案 / 研討會資料",
      "12-18 09.05",
      () => {},
    );
    expect(shown(notice)).toEqual({
      tone: "warn",
      text: "已把 1 篇筆記和 1 個其他檔案匯入「專案 / 研討會資料」。這 2 個檔案超過 100 MB 的上限，沒有匯入：",
      lines: ["講座錄影.mp4（120 MB）", "原始素材.zip（340 MB）"],
      actions: ["關閉"],
    });
  });

  test("lists five at most, and says how many more there are", () => {
    const large = Array.from({ length: 7 }, (_, index) => ({
      file: planned(`影片 ${index + 1}.mov`, 101 * MB + index * 10 * MB),
      limit: 100 * MB,
    }));
    const notice = importNotice(done([planned("a.md")], large), "工作", "12-18 09.05", () => {});
    expect(notice.text).toBe(
      "已把 1 篇筆記匯入「工作」。這 7 個檔案超過 100 MB 的上限，沒有匯入：",
    );
    expect(notice.lines).toEqual([
      "影片 1.mov（101 MB）",
      "影片 2.mov（111 MB）",
      "影片 3.mov（121 MB）",
      "影片 4.mov（131 MB）",
      "影片 5.mov（141 MB）",
      "還有 2 個",
    ]);
  });

  test("tells other failures apart from the files too large", () => {
    const notice = importNotice(
      done(
        [planned("a.md")],
        [{ file: planned("大.pdf", 150 * MB), limit: 100 * MB }],
        [planned("b.png"), planned("c.png")],
      ),
      "工作",
      "12-18 09.05",
      () => {},
    );
    expect(notice.text).toBe(
      "已把 1 篇筆記匯入「工作」。2 個檔案沒有匯入。這 1 個檔案超過 100 MB 的上限，沒有匯入：",
    );
    expect(notice.lines).toEqual(["大.pdf（150 MB）"]);
  });

  test("names each limit when notes and other files are over different ones", () => {
    const notice = importNotice(
      done(
        [],
        [
          { file: planned("長.md", 2 * MB), limit: 1.5 * MB },
          { file: planned("大.pdf", 150 * MB), limit: 100 * MB },
        ],
      ),
      "工作",
      "12-18 09.05",
      () => {},
    );
    expect(notice.text).toBe(
      "沒有可以匯入的檔案。這 2 個檔案超過上限（筆記 1.5 MB、其他檔案 100 MB），沒有匯入：",
    );
    expect(notice.lines).toEqual(["長.md（2 MB）", "大.pdf（150 MB）"]);
  });

  test("other failures alone keep their one sentence", () => {
    const notice = importNotice(
      done([planned("a.md")], [], [planned("b.png")]),
      "工作",
      "x",
      () => {},
    );
    expect(shown(notice)).toEqual({
      tone: "warn",
      text: "已把 1 篇筆記匯入「工作」。1 個檔案沒有匯入。",
      lines: undefined,
      actions: ["關閉"],
    });
  });
});

const LIMITS: SizeLimits = { attachment: 20, note: 10, unhashedUpload: 20 };

/** A memory server that records the path of each create it is sent. */
const recordingServer = (limits: SizeLimits) => {
  const inner = createMemoryServerVault({ files: {} }, { limits });
  const created: string[] = [];
  const server: MemoryServerVault = {
    ...inner,
    create: async (path, content) => {
      created.push(path);
      return inner.create(path, content);
    },
  };
  return { server, created };
};

const pathsOn = async (server: MemoryServerVault): Promise<string[]> => {
  const listed = await server.list();
  if (listed._tag === "Err") return panic("the memory server lists", listed.error);
  return listed.value.entries.flatMap((entry) => (entry.kind === "file" ? [entry.path] : []));
};

describe("importing into a vault on a Kushi server", () => {
  test("sends no file over the limits, and names each with its limit", async () => {
    const { server, created } = recordingServer(LIMITS);
    const vault = kushiServerVault("工作", server);
    const pending = await readDrop(
      vault,
      [
        droppedFolder("資料", [
          droppedFile("短.md", "短"),
          droppedFile("長.md", "很長很長很長"),
          droppedFile("小.png", "PNG"),
          droppedFile("大.pdf", "x".repeat(21)),
        ]),
      ],
      undefined,
    );
    if (pending._tag === "Err") return panic("the drop reads", pending.error);

    const imported = await importInto(vault, pending.value, undefined, new Date(), {
      limits: LIMITS,
    });

    expect(imported.tooLarge.map(({ file, limit }) => [file.to, limit])).toEqual([
      ["資料/長.md", 10],
      ["資料/大.pdf", 20],
    ]);
    expect(created.toSorted()).toEqual(["資料/小.png", "資料/短.md"]);
    expect((await pathsOn(server)).toSorted()).toEqual(["資料/小.png", "資料/短.md"]);
    expect(vault.remote.online()).toBe(true);
    return undefined;
  });

  test("names a file the server refuses as too large, though it was within the limits checked", async () => {
    const { server } = recordingServer({ ...LIMITS, attachment: 2 });
    const vault = kushiServerVault("工作", server);
    const pending = await readDrop(vault, [droppedFile("小.png", "PNG")], undefined);
    if (pending._tag === "Err") return panic("the drop reads", pending.error);

    const imported = await importInto(vault, pending.value, undefined, new Date(), {
      limits: LIMITS,
    });

    expect(imported.tooLarge.map(({ file, limit }) => [file.to, limit])).toEqual([["小.png", 2]]);
    expect(vault.remote.online()).toBe(true);
    return undefined;
  });
});

/** A file dropped from the computer that cannot be read once the import comes to it. */
const unreadableFile = (name: string): DroppedEntry => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (success) =>
    success(
      new (class extends File {
        override arrayBuffer = () => Promise.reject(new Error("gone"));
      })(["x"], name),
    ),
});

describe("the result of an import, in the activity log", () => {
  test("is read from the server once the import is done: how many came in, and each file left out and why", async () => {
    const server = createMemoryServerVault({ files: { "專案/a.md": "A" } }, { limits: LIMITS });
    const vault = kushiServerVault("工作", server);
    const pending = await readDrop(
      vault,
      [
        droppedFolder("資料", [
          droppedFile("短.md", "短"),
          droppedFile("小.png", "PNG"),
          droppedFile("大.pdf", "x".repeat(21)),
          unreadableFile("壞.png"),
        ]),
      ],
      notePath("專案"),
    );
    if (pending._tag === "Err") return panic("the drop reads", pending.error);

    await importInto(vault, pending.value, notePath("專案"), new Date(), { limits: LIMITS });

    // The report goes to the server after the import, not before it is done.
    await vi.waitFor(async () => {
      const page = await server.activity({ problems: true });
      if (page._tag === "Err") return panic("the activity log reads", page.error);
      expect(page.value.entries.map((entry) => entry.event)).toEqual([
        {
          type: "imported",
          folder: "專案",
          imported: 2,
          notImported: 2,
          failed: [
            { path: "專案/資料/大.pdf", reason: { _tag: "TooLarge", size: 21, limit: 20 } },
            { path: "專案/資料/壞.png", reason: { _tag: "Unreadable" } },
          ],
        },
      ]);
      return undefined;
    });
    return undefined;
  });

  test("an import where every file came in is logged, but not as a problem", async () => {
    const server = createMemoryServerVault({ files: {} }, { limits: LIMITS });
    const vault = kushiServerVault("工作", server);
    const pending = await readDrop(vault, [droppedFile("短.md", "短")], undefined);
    if (pending._tag === "Err") return panic("the drop reads", pending.error);

    await importInto(vault, pending.value, undefined, new Date(), { limits: LIMITS });

    await vi.waitFor(async () => {
      const all = await server.activity();
      if (all._tag === "Err") return panic("the activity log reads", all.error);
      expect(all.value.entries.map((entry) => entry.event)).toContainEqual({
        type: "imported",
        imported: 1,
        notImported: 0,
        failed: [],
      });
      expect(all.value.problems).toBe(0);
      return undefined;
    });
    return undefined;
  });

  test("a note too large, imported while offline, is one problem: the import's, not a change left waiting", async () => {
    const memory = createMemoryServerVault({ files: {} }, { limits: LIMITS });
    let reachable = true;
    const offline = async () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: async () => (reachable ? memory.list() : offline()),
      create: async (...args) => (reachable ? memory.create(...args) : offline()),
      write: async (...args) => (reachable ? memory.write(...args) : offline()),
      report: async (reports) => (reachable ? memory.report(reports) : offline()),
    };
    const events = new EventTarget();
    const { vault } = kushiServerAdapter("工作", server, { limits: LIMITS, events });
    await vault.listTree();
    const pending = await readDrop(
      vault,
      [droppedFile("短.md", "短"), droppedFile("長.md", "很長很長很長")],
      undefined,
    );
    if (pending._tag === "Err") return panic("the drop reads", pending.error);

    reachable = false;
    await importInto(vault, pending.value, undefined, new Date(), { limits: LIMITS });
    reachable = true;
    events.dispatchEvent(new Event("online"));

    await vi.waitFor(async () => {
      const problems = await memory.activity({ problems: true });
      if (problems._tag === "Err") return panic("the activity log reads", problems.error);
      expect(problems.value.entries.map((entry) => entry.event)).toEqual([
        {
          type: "imported",
          imported: 1,
          notImported: 1,
          failed: [{ path: "長.md", reason: { _tag: "TooLarge", size: 18, limit: 10 } }],
        },
      ]);
      expect(await pathsOn(memory)).toEqual(["短.md"]);
      return undefined;
    });
    return undefined;
  });
});
