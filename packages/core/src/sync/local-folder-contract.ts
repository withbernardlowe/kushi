import { describe, expect, test } from "vitest";
import { panic } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { hashCacheText, LOCAL_HASH_CACHE_PATH, parseHashCache } from "./hash-cache.ts";
import type { LocalEntry, LocalFolder } from "./local-folder.ts";

/** What a local folder holds before a contract test. */
export type LocalFolderSeed = {
  /** Text by path, spelled as it is stored: a name may be in NFD, as macOS may store it. */
  readonly files: Readonly<Record<string, string>>;
  /** Folders that exist even with nothing inside. */
  readonly folders?: readonly string[];
};

/** A local folder opened for a contract test, with a way to look at what it stores. */
export type OpenedLocalFolder = {
  readonly folder: LocalFolder;
  /**
   * Every file outside the device's state folder (`.kushi/local/`), as text,
   * by its name as stored: what another program opening the folder sees.
   */
  readonly stored: () => Promise<Record<string, string>>;
};

/** Opens a local folder holding `seed`, fresh for each test. */
export type OpenLocalFolder = (seed: LocalFolderSeed) => Promise<OpenedLocalFolder>;

const unwrap = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

/** The `_tag` of an error result, or "Ok". */
const tagOf = (result: { _tag: "Ok" } | { _tag: "Err"; error: { _tag: string } }): string =>
  result._tag === "Ok" ? "Ok" : result.error._tag;

/** Every entry, one line each, in path order: what the contract cares about, not the order. */
const lines = (entries: readonly LocalEntry[]): string[] =>
  entries
    .map((entry) =>
      entry.kind === "file" ? `file ${entry.path} ${entry.hash}` : `folder ${entry.path}`,
    )
    .toSorted();

/**
 * `lines`, leaving out the `.kushi` folder: a folder may make it for its own
 * state (a probe of case sensitivity, a temporary file in `.kushi/local`).
 */
const withoutKushi = (entries: readonly LocalEntry[]): string[] =>
  lines(entries).filter((line) => line !== "folder .kushi");

/** The hash the mirror computes for `text` stored as UTF-8. */
const hash = (text: string) => sha256Hex(encodeUtf8(text));

const bytes = (text: string): Uint8Array<ArrayBuffer> => encodeUtf8(text);

/**
 * The behaviour every local side of the mirror shares. The in-memory folder,
 * the CLI's folder on disk and the browser's File System Access folder each
 * call this with a way to open a folder holding a seed.
 */
export const describeLocalFolderContract = (open: OpenLocalFolder): void => {
  describe("a local folder", () => {
    test("lists every file with its content hash, and every folder", async () => {
      const { folder } = await open({
        files: { "README.md": "hi", "日記/2026-12-10.md": "今天" },
        folders: ["空的"],
      });
      expect(withoutKushi(unwrap(await folder.list()))).toEqual(
        [
          `file README.md ${hash("hi")}`,
          "folder 日記",
          `file 日記/2026-12-10.md ${hash("今天")}`,
          "folder 空的",
        ].toSorted(),
      );
    });

    test("leaves out the device's own state in .kushi/local, but not the rest of .kushi", async () => {
      const { folder } = await open({
        files: { ".kushi/ignore": "x/\n", ".kushi/local/state.json": "{}" },
        folders: [".kushi/local/tmp"],
      });
      expect(lines(unwrap(await folder.list()))).toEqual(
        ["folder .kushi", `file .kushi/ignore ${hash("x/\n")}`].toSorted(),
      );
    });

    test("lists a name stored in NFD in NFC, and writes to it under its own spelling", async () => {
      const nfc = "café.md".normalize("NFC");
      const nfd = "café.md".normalize("NFD");
      const { folder, stored } = await open({ files: { [nfd]: "same" } });

      expect(withoutKushi(unwrap(await folder.list()))).toEqual([`file ${nfc} ${hash("same")}`]);
      unwrap(await folder.write(notePath(nfc), bytes("edited"), hash("same")));

      expect(await stored()).toEqual({ [nfd]: "edited" });
    });

    test("reads a file's bytes; a missing file is FileNotFound", async () => {
      const { folder } = await open({ files: { "a.md": "內容" } });
      expect(unwrap(decodeUtf8(unwrap(await folder.read(notePath("a.md")))))).toBe("內容");
      expect(tagOf(await folder.read(notePath("b.md")))).toBe("FileNotFound");
    });

    describe("write", () => {
      test("puts a new file in place, with the folders above it, and nothing else", async () => {
        const { folder, stored } = await open({ files: {} });
        unwrap(await folder.write(notePath("專案/Kushi/設計.md"), bytes("新的"), undefined));
        expect(await stored()).toEqual({ "專案/Kushi/設計.md": "新的" });
        expect(withoutKushi(unwrap(await folder.list()))).toEqual(
          [
            "folder 專案",
            "folder 專案/Kushi",
            `file 專案/Kushi/設計.md ${hash("新的")}`,
          ].toSorted(),
        );
      });

      test("replaces a file that still has the hash the mirror saw", async () => {
        const { folder, stored } = await open({ files: { "a.md": "old" } });
        unwrap(await folder.write(notePath("a.md"), bytes("new"), hash("old")));
        expect(await stored()).toEqual({ "a.md": "new" });
      });

      test("is refused with LocalChanged when another program changed the file", async () => {
        const { folder, stored } = await open({ files: { "a.md": "changed by Obsidian" } });
        const written = await folder.write(notePath("a.md"), bytes("new"), hash("old"));
        expect(tagOf(written)).toBe("LocalChanged");
        expect(await stored()).toEqual({ "a.md": "changed by Obsidian" });
      });

      test("is refused with LocalChanged when a file appeared where none was expected", async () => {
        const { folder, stored } = await open({ files: { "a.md": "made by Obsidian" } });
        expect(tagOf(await folder.write(notePath("a.md"), bytes("new"), undefined))).toBe(
          "LocalChanged",
        );
        expect(await stored()).toEqual({ "a.md": "made by Obsidian" });
      });

      test("is refused with LocalChanged when a folder is at the path", async () => {
        const { folder } = await open({ files: {}, folders: ["a.md"] });
        expect(tagOf(await folder.write(notePath("a.md"), bytes("new"), undefined))).toBe(
          "LocalChanged",
        );
      });

      test("cannot put a file under a file", async () => {
        const { folder, stored } = await open({ files: { a: "a file" } });
        expect(tagOf(await folder.write(notePath("a/b.md"), bytes("new"), undefined))).toBe(
          "CannotHoldName",
        );
        expect(await stored()).toEqual({ a: "a file" });
      });
    });

    describe("deleteFile", () => {
      test("deletes a file that still has the hash the mirror saw", async () => {
        const { folder, stored } = await open({ files: { "a.md": "old", "b.md": "b" } });
        unwrap(await folder.deleteFile(notePath("a.md"), hash("old")));
        expect(await stored()).toEqual({ "b.md": "b" });
      });

      test("is refused with LocalChanged when another program changed the file", async () => {
        const { folder, stored } = await open({ files: { "a.md": "changed" } });
        expect(tagOf(await folder.deleteFile(notePath("a.md"), hash("old")))).toBe("LocalChanged");
        expect(await stored()).toEqual({ "a.md": "changed" });
      });

      test("is fine when the file is already gone", async () => {
        const { folder } = await open({ files: {} });
        expect(tagOf(await folder.deleteFile(notePath("a.md"), hash("old")))).toBe("Ok");
      });
    });

    describe("rename", () => {
      test("moves a file that still has the hash the mirror saw, making the folders above", async () => {
        const { folder, stored } = await open({ files: { "a.md": "a" } });
        unwrap(await folder.rename(notePath("a.md"), notePath("x/y/b.md"), hash("a")));
        expect(await stored()).toEqual({ "x/y/b.md": "a" });
      });

      test("moves a folder with everything inside it", async () => {
        const { folder, stored } = await open({
          files: { "舊/a.md": "a", "舊/內/b.md": "b" },
          folders: ["舊/空"],
        });
        unwrap(await folder.rename(notePath("舊"), notePath("新/目錄"), undefined));
        expect(await stored()).toEqual({ "新/目錄/a.md": "a", "新/目錄/內/b.md": "b" });
        expect(
          withoutKushi(unwrap(await folder.list())).filter((line) => line.startsWith("folder")),
        ).toEqual(
          ["folder 新", "folder 新/目錄", "folder 新/目錄/內", "folder 新/目錄/空"].toSorted(),
        );
      });

      test("is refused with LocalChanged when the file changed or is gone", async () => {
        const { folder, stored } = await open({ files: { "a.md": "changed" } });
        expect(tagOf(await folder.rename(notePath("a.md"), notePath("b.md"), hash("a")))).toBe(
          "LocalChanged",
        );
        expect(tagOf(await folder.rename(notePath("c.md"), notePath("d.md"), hash("a")))).toBe(
          "LocalChanged",
        );
        expect(await stored()).toEqual({ "a.md": "changed" });
      });

      test("is refused with LocalChanged when something is already at the new path", async () => {
        const { folder, stored } = await open({ files: { "a.md": "a", "b.md": "b" } });
        expect(tagOf(await folder.rename(notePath("a.md"), notePath("b.md"), hash("a")))).toBe(
          "LocalChanged",
        );
        expect(await stored()).toEqual({ "a.md": "a", "b.md": "b" });
      });
    });

    describe("folders", () => {
      test("createFolder makes the folder with the folders above it; already there is fine", async () => {
        const { folder } = await open({ files: {}, folders: ["a"] });
        unwrap(await folder.createFolder(notePath("a/b/c")));
        unwrap(await folder.createFolder(notePath("a")));
        expect(withoutKushi(unwrap(await folder.list()))).toEqual([
          "folder a",
          "folder a/b",
          "folder a/b/c",
        ]);
      });

      test("createFolder cannot make a folder where a file is", async () => {
        const { folder } = await open({ files: { a: "a file" } });
        expect(tagOf(await folder.createFolder(notePath("a/b")))).toBe("CannotHoldName");
      });

      test("deleteFolder deletes an empty folder; already gone is fine", async () => {
        const { folder } = await open({ files: {}, folders: ["a/b"] });
        unwrap(await folder.deleteFolder(notePath("a/b")));
        expect(tagOf(await folder.deleteFolder(notePath("gone")))).toBe("Ok");
        expect(withoutKushi(unwrap(await folder.list()))).toEqual(["folder a"]);
      });

      test("deleteFolder is refused with FolderNotEmpty when something is inside", async () => {
        const { folder, stored } = await open({ files: { "a/b.md": "b" }, folders: ["c/d"] });
        expect(tagOf(await folder.deleteFolder(notePath("a")))).toBe("FolderNotEmpty");
        expect(tagOf(await folder.deleteFolder(notePath("c")))).toBe("FolderNotEmpty");
        expect(await stored()).toEqual({ "a/b.md": "b" });
      });
    });
  });
};

/** A local folder on a real file system, opened for the hash cache's contract test. */
export type OpenedCachedFolder = OpenedLocalFolder & {
  /** Writes `text` at `path` from the root, as another program would (`.kushi/local/` too). */
  readonly put: (path: string, text: string) => Promise<void>;
  /** The text at `path` from the root (`.kushi/local/` too); undefined when there is none. */
  readonly peek: (path: string) => Promise<string | undefined>;
};

/**
 * The hash cache every local folder on a real file system keeps: the CLI's
 * folder on disk and the browser's File System Access folder. A file whose
 * size and modification time have not changed is not read again; the cache
 * is in `.kushi/local/`, in the format both read.
 */
export const describeHashCacheContract = (
  open: (seed: LocalFolderSeed) => Promise<OpenedCachedFolder>,
): void => {
  describe("a local folder's hash cache", () => {
    const listedHash = async (folder: LocalFolder, path: string) =>
      unwrap(await folder.list()).find((entry) => entry.path === path);

    /** A hash no content has: what the cache says once a test has tampered with it. */
    const PLANTED = "f".repeat(64);

    /** Lists `folder`, then plants a hash for `path` in its cache without touching the file. */
    const plant = async (opened: OpenedCachedFolder, path: string) => {
      unwrap(await opened.folder.list());
      const cache = new Map(parseHashCache(await opened.peek(LOCAL_HASH_CACHE_PATH)));
      const entry = cache.get(path) ?? panic(`${path} is not in the cache`);
      cache.set(path, { ...entry, hash: PLANTED });
      await opened.put(LOCAL_HASH_CACHE_PATH, hashCacheText(cache));
    };

    test("remembers each file's hash and size in .kushi/local, in the shared format", async () => {
      const opened = await open({ files: { "a.md": "hi", "日記/b.md": "今天" } });
      unwrap(await opened.folder.list());
      const cache = parseHashCache(await opened.peek(LOCAL_HASH_CACHE_PATH));
      expect(
        [...cache].map(([path, entry]) => `${path} ${entry.hash} ${entry.size}`).toSorted(),
      ).toEqual([`a.md ${hash("hi")} 2`, `日記/b.md ${hash("今天")} 6`].toSorted());
    });

    test("does not read a file again while its size and modification time are unchanged", async () => {
      const opened = await open({ files: { "a.md": "hi" } });
      await plant(opened, "a.md");
      expect(await listedHash(opened.folder, "a.md")).toEqual({
        kind: "file",
        path: "a.md",
        hash: PLANTED,
      });
    });

    test("reads a file again once its size changed", async () => {
      const opened = await open({ files: { "a.md": "hi" } });
      await plant(opened, "a.md");
      await opened.put("a.md", "a longer text");
      expect(await listedHash(opened.folder, "a.md")).toEqual({
        kind: "file",
        path: "a.md",
        hash: hash("a longer text"),
      });
    });

    test("reads every file when the cache is not one it can read", async () => {
      const opened = await open({ files: { "a.md": "hi" } });
      await opened.put(LOCAL_HASH_CACHE_PATH, "{ torn");
      expect(await listedHash(opened.folder, "a.md")).toEqual({
        kind: "file",
        path: "a.md",
        hash: hash("hi"),
      });
    });

    test("forgets a file once it is gone", async () => {
      const opened = await open({ files: { "a.md": "a", "b.md": "b" } });
      unwrap(await opened.folder.list());
      unwrap(await opened.folder.deleteFile(notePath("b.md"), hash("b")));
      unwrap(await opened.folder.list());
      const cache = parseHashCache(await opened.peek(LOCAL_HASH_CACHE_PATH));
      expect([...cache.keys()]).toEqual(["a.md"]);
    });
  });
};
