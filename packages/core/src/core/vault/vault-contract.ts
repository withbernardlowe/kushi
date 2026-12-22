import { describe, expect, test, vi } from "vitest";
import { match, panic } from "../../lib/result/index.ts";
import { encodeUtf8 } from "../../lib/utf8/index.ts";
import { parseNotePath, type NotePath } from "./note-path.ts";
import type { Vault, VaultEntry, VaultFile } from "./vault.ts";

/** What a vault holds before a contract test: its folder name, files and empty folders. */
export type VaultSeed = {
  readonly name: string;
  /** Content by path: text, which adapters store as UTF-8, or bytes stored as they are. */
  readonly files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>;
  /** Folders that exist even with nothing inside. */
  readonly folders?: readonly string[];
};

/** A path for tests, which must be valid. */
export const notePath = (raw: string): NotePath =>
  match(parseNotePath(raw), {
    Ok: ({ value }) => value,
    Err: () => panic(`bad path in a contract test: ${raw}`),
  });

/** Every entry, one line each, in path order: what the contract cares about, not the order. */
const flatten = (entries: readonly VaultEntry[]): string[] =>
  entries
    .flatMap((entry) => [
      `${entry.kind} ${entry.path} ${entry.name}`,
      ...(entry.kind === "folder" ? flatten(entry.children) : []),
    ])
    .toSorted();

/** The file at `raw`, as the vault lists it. */
const listedFile = async (vault: Vault, raw: string): Promise<VaultFile> => {
  const find = (entries: readonly VaultEntry[]): VaultEntry | undefined => {
    for (const entry of entries) {
      if (entry.path === raw) return entry;
      const inside = entry.kind === "folder" ? find(entry.children) : undefined;
      if (inside !== undefined) return inside;
    }
    return undefined;
  };
  const entry = find(unwrap(await vault.listTree()));
  return entry?.kind === "file" ? entry : panic(`${raw} is not listed as a file`);
};

/** The modification time of the file at `raw`, as the vault lists it. */
const modifiedAt = async (vault: Vault, raw: string): Promise<number> => {
  const entry = await listedFile(vault, raw);
  return entry.modifiedAt ?? panic(`${raw} is listed without a modification time`);
};

/** Waits until the clock has moved on from `time`, so what is written next is newer. */
const pastTime = (time: number): Promise<void> =>
  vi.waitFor(() => expect(Date.now()).toBeGreaterThan(time), { interval: 5 });

const unwrap = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

/**
 * The behaviour every vault adapter shares. Each adapter's test file calls
 * this with a way to make a vault holding `seed`, so the in-memory vault
 * and the real ones are held to the same rules.
 */
export const describeVaultContract = (open: (seed: VaultSeed) => Promise<Vault>): void => {
  describe("a vault adapter", () => {
    test("is named after its folder", async () => {
      const vault = await open({ name: "我的筆記", files: {} });
      expect(vault.name).toBe("我的筆記");
    });

    test("lists every folder and file, nested, with its name and path", async () => {
      const vault = await open({
        name: "v",
        files: {
          "README.md": "",
          "日記/2026-12-10.md": "",
          "專案/Kushi/設計.md": "",
          "專案/cover.png": "",
        },
      });
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        [
          "file README.md README.md",
          "folder 日記 日記",
          "file 日記/2026-12-10.md 2026-12-10.md",
          "folder 專案 專案",
          "folder 專案/Kushi Kushi",
          "file 專案/Kushi/設計.md 設計.md",
          "file 專案/cover.png cover.png",
        ].toSorted(),
      );
    });

    test("leaves out folders and files whose names start with a dot, and what is inside them", async () => {
      const vault = await open({
        name: "v",
        files: {
          ".obsidian/app.json": "{}",
          ".git/objects/ab/cdef": "",
          ".hidden.md": "",
          "日記/.DS_Store": "",
          "日記/a.md": "",
        },
        folders: [".kushi", "日記/.trash"],
      });
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        ["folder 日記 日記", "file 日記/a.md a.md"].toSorted(),
      );
    });

    test("lists folders with nothing inside", async () => {
      const vault = await open({ name: "v", files: {}, folders: ["空的", "外/裡"] });
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        ["folder 空的 空的", "folder 外 外", "folder 外/裡 裡"].toSorted(),
      );
    });

    test("lists each file with its modification time, and folders without one", async () => {
      const vault = await open({ name: "v", files: { "日記/a.md": "一" } });
      // A real file system rounds its times; a minute either way is not another clock.
      const time = await modifiedAt(vault, "日記/a.md");
      expect(Math.abs(Date.now() - time)).toBeLessThan(60_000);
      const [folder] = unwrap(await vault.listTree());
      expect(folder).toMatchObject({ kind: "folder", path: "日記" });
      expect(folder).not.toHaveProperty("modifiedAt");
    });

    test("lists each file with the version reading it gives, before and after a write", async () => {
      const vault = await open({ name: "v", files: { "日記/a.md": "一", "圖.png": "" } });
      const path = notePath("日記/a.md");
      const listedVersion = async () => (await listedFile(vault, path)).version;
      const read = unwrap(await vault.readNote(path));
      expect(await listedVersion()).toEqual(read.version);
      const image = unwrap(await vault.readVersion(notePath("圖.png")));
      expect((await listedFile(vault, "圖.png")).version).toEqual(image);

      const written = unwrap(await vault.writeNote(path, "一改了", read.version));
      expect((await listedVersion())?.token).toBe(written.token);
      expect(written.token).not.toBe(read.version.token);
    });

    test("writing a note makes its modification time newer, and no other file's", async () => {
      const vault = await open({ name: "v", files: { "a.md": "一", "b.md": "二" } });
      const before = await modifiedAt(vault, "a.md");
      const other = await modifiedAt(vault, "b.md");
      const { version } = unwrap(await vault.readNote(notePath("a.md")));
      await pastTime(before);
      unwrap(await vault.writeNote(notePath("a.md"), "一改", version));
      expect(await modifiedAt(vault, "a.md")).toBeGreaterThan(before);
      expect(await modifiedAt(vault, "b.md")).toBe(other);
    });

    test("a file created is newer than those already there", async () => {
      const vault = await open({ name: "v", files: { "a.md": "一" } });
      const before = await modifiedAt(vault, "a.md");
      await pastTime(before);
      unwrap(await vault.createNote(notePath("新的.md"), ""));
      unwrap(await vault.createFile(notePath("圖.png"), new Uint8Array([1])));
      expect(await modifiedAt(vault, "新的.md")).toBeGreaterThan(before);
      expect(await modifiedAt(vault, "圖.png")).toBeGreaterThan(before);
    });

    test.each([
      ["renaming", "日記/b.md"],
      ["moving to another folder", "專案/2026/a.md"],
    ])("%s a file keeps its modification time", async (_, to) => {
      const vault = await open({ name: "v", files: { "日記/a.md": "一" } });
      const before = await modifiedAt(vault, "日記/a.md");
      const version = unwrap(await vault.readVersion(notePath("日記/a.md")));
      await pastTime(before);
      unwrap(await vault.moveFile(notePath("日記/a.md"), notePath(to), version));
      expect(await modifiedAt(vault, to)).toBe(before);
    });

    test.each([
      ["CRLF line ends", "第一行\r\n第二行\r\n"],
      ["trailing spaces", "行尾空白   \n\t\n"],
      ["no final newline", "# 標題\n最後一行"],
      ["a byte order mark", "﻿# 有 BOM 的筆記\n"],
      ["mixed scripts and emoji", "中文 English 日本語 👩‍👩‍👧 🇹🇼\n"],
      ["nothing", ""],
    ])("reads a note with %s exactly as it is", async (_, text) => {
      const vault = await open({ name: "v", files: { "日記/a.md": text } });
      expect(unwrap(await vault.readNote(notePath("日記/a.md"))).text).toBe(text);
    });

    test("reading a file that is not UTF-8 as a note fails with NotUtf8", async () => {
      const vault = await open({
        name: "v",
        files: { "latin1.md": new Uint8Array([0x63, 0x61, 0x66, 0xe9]) },
      });
      const result = await vault.readNote(notePath("latin1.md"));
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "NotUtf8", path: "latin1.md" }),
      );
    });

    test("gives the same version when nothing changed", async () => {
      const vault = await open({ name: "v", files: { "a.md": "中文ab" } });
      const first = unwrap(await vault.readNote(notePath("a.md")));
      const again = unwrap(await vault.readNote(notePath("a.md")));
      expect(again.version).toEqual(first.version);
    });

    test.each([
      ["a file that is not there", "missing.md"],
      ["a file in a folder that is not there", "nowhere/a.md"],
      ["a folder", "日記"],
    ])("reading %s fails with FileNotFound", async (_, raw) => {
      const vault = await open({ name: "v", files: { "日記/a.md": "" } });
      const result = await vault.readNote(notePath(raw));
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: raw }),
      );
    });

    test.each([
      ["a note", "日記/a.md", encodeUtf8("\uFEFF# 筆記\r\n")],
      [
        "an image",
        "附件/咖啡豆.png",
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ],
      ["a file that is not UTF-8", "latin1.txt", new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0xff])],
      ["an empty file", "空的.bin", new Uint8Array([])],
    ])("reads the bytes of %s exactly as they are", async (_, raw, bytes) => {
      const vault = await open({ name: "v", files: { [raw]: bytes } });
      expect(unwrap(await vault.readBytes(notePath(raw)))).toEqual(bytes);
    });

    test("reads a file seeded as text as its UTF-8 bytes", async () => {
      const vault = await open({ name: "v", files: { "a.md": "中a" } });
      expect(unwrap(await vault.readBytes(notePath("a.md")))).toEqual(
        new Uint8Array([0xe4, 0xb8, 0xad, 0x61]),
      );
    });

    test.each([
      ["a file that is not there", "missing.png"],
      ["a file in a folder that is not there", "nowhere/a.png"],
      ["a folder", "日記"],
    ])("reading the bytes of %s fails with FileNotFound", async (_, raw) => {
      const vault = await open({ name: "v", files: { "日記/a.md": "" } });
      const result = await vault.readBytes(notePath(raw));
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: raw }),
      );
    });

    test.each([
      ["CRLF line ends", "第一行\r\n第二行改過\r\n"],
      ["trailing spaces", "行尾空白   \n\t\n改過"],
      ["no final newline", "# 標題\n改過的最後一行"],
      ["a byte order mark", "\uFEFF# 有 BOM 的筆記\n改過\n"],
      ["nothing", ""],
    ])("writes a note with %s so it reads back exactly as written", async (_, text) => {
      const vault = await open({ name: "v", files: { "日記/a.md": "原本的內容\n" } });
      const path = notePath("日記/a.md");
      const read = unwrap(await vault.readNote(path));
      const written = unwrap(await vault.writeNote(path, text, read.version));
      const again = unwrap(await vault.readNote(path));
      expect(again.text).toBe(text);
      expect(again.version.token).toBe(written.token);
    });

    test("writes again with the version the last write gave", async () => {
      const vault = await open({ name: "v", files: { "a.md": "一" } });
      const path = notePath("a.md");
      const read = unwrap(await vault.readNote(path));
      const first = unwrap(await vault.writeNote(path, "一二", read.version));
      unwrap(await vault.writeNote(path, "一二三", first));
      expect(unwrap(await vault.readNote(path)).text).toBe("一二三");
    });

    test("writing with a version the file no longer has fails with ChangedOutside, and writes nothing", async () => {
      const vault = await open({ name: "v", files: { "a.md": "一" } });
      const path = notePath("a.md");
      const stale = unwrap(await vault.readNote(path)).version;
      unwrap(await vault.writeNote(path, "外面改的", stale));
      const result = await vault.writeNote(path, "Kushi 改的內容", stale);
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "ChangedOutside", path: "a.md" }),
      );
      expect(unwrap(await vault.readNote(path)).text).toBe("外面改的");
    });

    test.each([
      ["a file that is not there", "missing.md"],
      ["a file in a folder that is not there", "nowhere/a.md"],
    ])("writing %s fails with FileNotFound, and creates nothing", async (_, raw) => {
      const vault = await open({ name: "v", files: { "a.md": "一" } });
      const version = unwrap(await vault.readNote(notePath("a.md"))).version;
      const result = await vault.writeNote(notePath(raw), "內容", version);
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: raw }),
      );
      expect(flatten(unwrap(await vault.listTree()))).toEqual(["file a.md a.md"]);
    });

    test("creates a new note that reads back exactly as written, with the version it gave", async () => {
      const vault = await open({ name: "v", files: { "日記/a.md": "" } });
      const path = notePath("日記/a（Kushi 衝突 12-10 09.05）.md");
      const created = unwrap(await vault.createNote(path, "\uFEFF第一行\r\n沒有結尾換行"));
      const read = unwrap(await vault.readNote(path));
      expect(read.text).toBe("\uFEFF第一行\r\n沒有結尾換行");
      expect(read.version.token).toBe(created.token);
    });

    test.each([
      ["a file", "a.md"],
      ["a folder", "日記"],
    ])(
      "creating a note where %s is fails with AlreadyExists, and changes nothing",
      async (_, raw) => {
        const vault = await open({ name: "v", files: { "a.md": "原本的", "日記/b.md": "" } });
        const result = await vault.createNote(notePath(raw), "新的");
        expect(result._tag === "Err" && result.error).toEqual(
          expect.objectContaining({ _tag: "AlreadyExists", path: raw }),
        );
        expect(unwrap(await vault.readNote(notePath("a.md"))).text).toBe("原本的");
        expect(flatten(unwrap(await vault.listTree()))).toEqual(
          ["file a.md a.md", "folder 日記 日記", "file 日記/b.md b.md"].toSorted(),
        );
      },
    );

    test("creating a note in folders that are not there creates them too", async () => {
      const vault = await open({ name: "v", files: { "日記/a.md": "" } });
      unwrap(await vault.createNote(notePath("日記/2026/12/散步.md"), "內容"));
      expect(unwrap(await vault.readNote(notePath("日記/2026/12/散步.md"))).text).toBe("內容");
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        [
          "folder 日記 日記",
          "file 日記/a.md a.md",
          "folder 日記/2026 2026",
          "folder 日記/2026/12 12",
          "file 日記/2026/12/散步.md 散步.md",
        ].toSorted(),
      );
    });

    test("creating a note where a file stands in place of one of its folders fails with FileNotFound", async () => {
      const vault = await open({ name: "v", files: { "a.md": "原本的" } });
      const result = await vault.createNote(notePath("a.md/b.md"), "內容");
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: "a.md/b.md" }),
      );
      expect(flatten(unwrap(await vault.listTree()))).toEqual(["file a.md a.md"]);
    });

    test("creates a file of any bytes, in folders that are not there, that reads back as written", async () => {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
      const vault = await open({ name: "v", files: { "日記/a.md": "" } });
      const created = unwrap(await vault.createFile(notePath("匯入/附件/圖.png"), bytes));
      expect(unwrap(await vault.readBytes(notePath("匯入/附件/圖.png")))).toEqual(bytes);
      expect(unwrap(await vault.readVersion(notePath("匯入/附件/圖.png")))).toEqual(created);
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        [
          "folder 日記 日記",
          "file 日記/a.md a.md",
          "folder 匯入 匯入",
          "folder 匯入/附件 附件",
          "file 匯入/附件/圖.png 圖.png",
        ].toSorted(),
      );
    });

    test.each([
      ["a file", "a.md"],
      ["a folder", "日記"],
    ])(
      "creating a file where %s is fails with AlreadyExists, and changes nothing",
      async (_, raw) => {
        const vault = await open({ name: "v", files: { "a.md": "原本的", "日記/b.md": "" } });
        const result = await vault.createFile(notePath(raw), encodeUtf8("新的"));
        expect(result._tag === "Err" && result.error).toEqual(
          expect.objectContaining({ _tag: "AlreadyExists", path: raw }),
        );
        expect(unwrap(await vault.readNote(notePath("a.md"))).text).toBe("原本的");
        expect(flatten(unwrap(await vault.listTree()))).toEqual(
          ["file a.md a.md", "folder 日記 日記", "file 日記/b.md b.md"].toSorted(),
        );
      },
    );

    test("creating a file where a file stands in place of one of its folders fails with FileNotFound", async () => {
      const vault = await open({ name: "v", files: { "a.md": "原本的" } });
      const result = await vault.createFile(notePath("a.md/b.png"), new Uint8Array([1]));
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: "a.md/b.png" }),
      );
      expect(flatten(unwrap(await vault.listTree()))).toEqual(["file a.md a.md"]);
    });

    test("gives the version of a note, the one reading it gives", async () => {
      const vault = await open({ name: "v", files: { "a.md": "\uFEFF# 筆記\r\n" } });
      const version = unwrap(await vault.readVersion(notePath("a.md")));
      expect(version).toEqual(unwrap(await vault.readNote(notePath("a.md"))).version);
    });

    test("gives the version of an image, the same each time while it is unchanged", async () => {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const vault = await open({ name: "v", files: { "附件/咖啡豆.png": bytes } });
      const version = unwrap(await vault.readVersion(notePath("附件/咖啡豆.png")));
      expect(unwrap(await vault.readVersion(notePath("附件/咖啡豆.png")))).toEqual(version);
    });

    test.each([
      ["a file that is not there", "missing.png"],
      ["a folder", "日記"],
    ])("giving the version of %s fails with FileNotFound", async (_, raw) => {
      const vault = await open({ name: "v", files: { "日記/a.md": "" } });
      const result = await vault.readVersion(notePath(raw));
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: raw }),
      );
    });

    test.each([
      ["a note", "日記/a.md", "日記/b.md", encodeUtf8("\uFEFF# 筆記\r\n結尾空白  ")],
      [
        "an image, to another folder",
        "日記/cover.png",
        "附件/cover.png",
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]),
      ],
    ])("moves %s with its bytes unchanged", async (_, from, to, bytes) => {
      const vault = await open({ name: "v", files: { [from]: bytes }, folders: ["附件"] });
      const version = unwrap(await vault.readVersion(notePath(from)));
      unwrap(await vault.moveFile(notePath(from), notePath(to), version));
      expect(unwrap(await vault.readBytes(notePath(to)))).toEqual(bytes);
      const gone = await vault.readBytes(notePath(from));
      expect(gone._tag === "Err" && gone.error._tag).toBe("FileNotFound");
    });

    test("moving a file into folders that are not there creates them", async () => {
      const vault = await open({ name: "v", files: { "a.md": "內容" } });
      const version = unwrap(await vault.readVersion(notePath("a.md")));
      unwrap(await vault.moveFile(notePath("a.md"), notePath("專案/2026/a.md"), version));
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        ["folder 專案 專案", "folder 專案/2026 2026", "file 專案/2026/a.md a.md"].toSorted(),
      );
      expect(unwrap(await vault.readNote(notePath("專案/2026/a.md"))).text).toBe("內容");
    });

    test("moving a file into .trash/ creates the folders, keeps its bytes, and the vault does not list it", async () => {
      const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x0d, 0x0a, 0x20, 0xff, 0x00]);
      const vault = await open({ name: "v", files: { "日記/圖.png": bytes, "a.md": "" } });
      const version = unwrap(await vault.readVersion(notePath("日記/圖.png")));
      const to = notePath(".trash/日記/圖.png");
      unwrap(await vault.moveFile(notePath("日記/圖.png"), to, version));
      expect(unwrap(await vault.readBytes(to))).toEqual(bytes);
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        ["folder 日記 日記", "file a.md a.md"].toSorted(),
      );
    });

    test.each([
      ["a file", "b.md"],
      ["a folder", "日記"],
    ])(
      "moving a file to where %s is fails with AlreadyExists, and moves nothing",
      async (_, to) => {
        const vault = await open({
          name: "v",
          files: { "a.md": "一", "b.md": "二", "日記/c.md": "" },
        });
        const version = unwrap(await vault.readVersion(notePath("a.md")));
        const result = await vault.moveFile(notePath("a.md"), notePath(to), version);
        expect(result._tag === "Err" && result.error).toEqual(
          expect.objectContaining({ _tag: "AlreadyExists", path: to }),
        );
        expect(unwrap(await vault.readNote(notePath("a.md"))).text).toBe("一");
        expect(unwrap(await vault.readNote(notePath("b.md"))).text).toBe("二");
      },
    );

    test("moving a file that is not there fails with FileNotFound, and creates nothing", async () => {
      const vault = await open({ name: "v", files: { "a.md": "一" } });
      const version = unwrap(await vault.readVersion(notePath("a.md")));
      const result = await vault.moveFile(notePath("missing.md"), notePath("新的/b.md"), version);
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: "missing.md" }),
      );
      expect(flatten(unwrap(await vault.listTree()))).toEqual(["file a.md a.md"]);
    });

    test("moving a file that is no longer at the version given fails with ChangedOutside, and moves nothing", async () => {
      const vault = await open({ name: "v", files: { "a.md": "一" } });
      const path = notePath("a.md");
      const stale = unwrap(await vault.readVersion(path));
      unwrap(await vault.writeNote(path, "外面改的", stale));
      const result = await vault.moveFile(path, notePath("b.md"), stale);
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "ChangedOutside", path: "a.md" }),
      );
      expect(flatten(unwrap(await vault.listTree()))).toEqual(["file a.md a.md"]);
      expect(unwrap(await vault.readNote(path)).text).toBe("外面改的");
    });
    test("creates a folder, along with the folders above it that are missing, empty", async () => {
      const vault = await open({ name: "v", files: { "日記/a.md": "" } });
      unwrap(await vault.createFolder(notePath("專案/2026/空的")));
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        [
          "folder 日記 日記",
          "file 日記/a.md a.md",
          "folder 專案 專案",
          "folder 專案/2026 2026",
          "folder 專案/2026/空的 空的",
        ].toSorted(),
      );
    });

    test.each([
      ["a folder", "日記"],
      ["a file", "日記/a.md"],
    ])("creating a folder where %s is fails with AlreadyExists", async (_, raw) => {
      const vault = await open({ name: "v", files: { "日記/a.md": "內容" } });
      const result = await vault.createFolder(notePath(raw));
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "AlreadyExists", path: raw }),
      );
      expect(unwrap(await vault.readNote(notePath("日記/a.md"))).text).toBe("內容");
    });

    test("creating a folder where a file stands in place of one above it fails with FileNotFound", async () => {
      const vault = await open({ name: "v", files: { "a.md": "" } });
      const result = await vault.createFolder(notePath("a.md/b"));
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: "a.md/b" }),
      );
      expect(flatten(unwrap(await vault.listTree()))).toEqual(["file a.md a.md"]);
    });

    test("removes an empty folder, and only it", async () => {
      const vault = await open({ name: "v", files: { "日記/a.md": "" }, folders: ["日記/空的"] });
      unwrap(await vault.removeEmptyFolder(notePath("日記/空的")));
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        ["folder 日記 日記", "file 日記/a.md a.md"].toSorted(),
      );
    });

    test("a folder a file was moved out of stays, empty, until it is removed", async () => {
      const vault = await open({ name: "v", files: { "日記/a.md": "" } });
      const version = unwrap(await vault.readVersion(notePath("日記/a.md")));
      unwrap(await vault.moveFile(notePath("日記/a.md"), notePath("a.md"), version));
      expect(flatten(unwrap(await vault.listTree()))).toEqual(
        ["folder 日記 日記", "file a.md a.md"].toSorted(),
      );
      unwrap(await vault.removeEmptyFolder(notePath("日記")));
      expect(flatten(unwrap(await vault.listTree()))).toEqual(["file a.md a.md"]);
    });

    test.each([
      ["a file", { "日記/a.md": "內容" }, []],
      ["an empty folder", {}, ["日記/空的"]],
    ])(
      "removing a folder holding %s fails with FolderNotEmpty, and removes nothing",
      async (_, files: Record<string, string>, folders: string[]) => {
        const vault = await open({ name: "v", files, folders });
        const before = flatten(unwrap(await vault.listTree()));
        const result = await vault.removeEmptyFolder(notePath("日記"));
        expect(result._tag === "Err" && result.error).toEqual(
          expect.objectContaining({ _tag: "FolderNotEmpty", path: "日記" }),
        );
        expect(flatten(unwrap(await vault.listTree()))).toEqual(before);
      },
    );

    test.each([
      ["nothing", "missing"],
      ["a file", "a.md"],
    ])("removing a folder where %s is fails with FileNotFound", async (_, raw) => {
      const vault = await open({ name: "v", files: { "a.md": "內容" } });
      const result = await vault.removeEmptyFolder(notePath(raw));
      expect(result._tag === "Err" && result.error).toEqual(
        expect.objectContaining({ _tag: "FileNotFound", path: raw }),
      );
      expect(unwrap(await vault.readNote(notePath("a.md"))).text).toBe("內容");
    });
  });
};
