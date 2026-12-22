import { describe, expect, test } from "vitest";
import { panic } from "../lib/result/index.ts";
import type { FileVersion, VaultEntry } from "../core/vault/index.ts";
import { notePath, type VaultSeed } from "../core/vault/vault-contract.ts";
import type { Capabilities, VaultAdapter } from "./capabilities.ts";

const unwrap = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

const failure = (result: { _tag: "Ok" } | { _tag: "Err"; error: unknown }): unknown =>
  result._tag === "Err" ? result.error : panic("expected Err");

/** Every path of a tree, folders too, sorted. */
const pathsOf = (entries: readonly VaultEntry[]): string[] =>
  entries
    .flatMap((entry): string[] =>
      entry.kind === "folder" ? [entry.path, ...pathsOf(entry.children)] : [entry.path],
    )
    .toSorted();

/**
 * The extended capabilities (擴充能力) an adapter has, held to the same rules
 * whichever adapter offers them. A part whose capability the adapter lacks
 * is skipped. Call it with a way to make an adapter holding `seed`.
 */
export const describeCapabilitiesContract = (open: (seed: VaultSeed) => Promise<VaultAdapter>) => {
  describe("the extended capabilities", () => {
    /** An adapter holding `seed`; the test is skipped when it lacks the capability `name`. */
    const openWith = async (
      name: keyof Capabilities,
      context: { skip: (note?: string) => never },
      seed: VaultSeed,
    ): Promise<VaultAdapter> => {
      const adapter = await open(seed);
      if (adapter.capabilities[name] === undefined) context.skip(`no ${name}`);
      return adapter;
    };

    describe("renaming with links (伺服器端改名並改寫連結)", () => {
      const rename = async (adapter: VaultAdapter, from: string, to: string) =>
        (adapter.capabilities.renameWithLinks ?? panic("no renameWithLinks"))(
          notePath(from),
          notePath(to),
        );

      test("renames a note and rewrites the links to it, giving the notes rewritten", async (context) => {
        const adapter = await openWith("renameWithLinks", context, {
          name: "v",
          files: { "想法.md": "", "日記/a.md": "見 [[想法]]", "b.md": "沒有連結" },
        });
        const { vault } = adapter;
        expect(unwrap(await rename(adapter, "想法.md", "靈感.md"))).toEqual({
          rewritten: ["日記/a.md"],
        });
        expect(unwrap(await vault.readNote(notePath("日記/a.md"))).text).toBe("見 [[靈感]]");
        expect(unwrap(await vault.readNote(notePath("b.md"))).text).toBe("沒有連結");
        expect(pathsOf(unwrap(await vault.listTree()))).toEqual(
          ["b.md", "日記", "日記/a.md", "靈感.md"].toSorted(),
        );
      });

      test("moves a folder with everything in it, rewriting the links in and out of it", async (context) => {
        const adapter = await openWith("renameWithLinks", context, {
          name: "v",
          files: { "日記/a.md": "[[日記/b]]", "日記/b.md": "", "c.md": "[[日記/a]]" },
          folders: ["日記/空的"],
        });
        const { vault } = adapter;
        unwrap(await rename(adapter, "日記", "舊/日記"));
        expect(pathsOf(unwrap(await vault.listTree()))).toEqual(
          ["c.md", "舊", "舊/日記", "舊/日記/a.md", "舊/日記/b.md", "舊/日記/空的"].toSorted(),
        );
        expect(unwrap(await vault.readNote(notePath("舊/日記/a.md"))).text).toBe("[[舊/日記/b]]");
        expect(unwrap(await vault.readNote(notePath("c.md"))).text).toBe("[[舊/日記/a]]");
      });

      test("fails with AlreadyExists when something is at the new path", async (context) => {
        const adapter = await openWith("renameWithLinks", context, {
          name: "v",
          files: { "a.md": "", "b.md": "" },
        });
        expect(failure(await rename(adapter, "a.md", "b.md"))).toEqual(
          expect.objectContaining({ _tag: "AlreadyExists", path: "b.md" }),
        );
      });

      test("fails with FileNotFound when nothing is at the old path", async (context) => {
        const adapter = await openWith("renameWithLinks", context, {
          name: "v",
          files: { "a.md": "" },
        });
        expect(failure(await rename(adapter, "missing.md", "b.md"))).toEqual(
          expect.objectContaining({ _tag: "FileNotFound", path: "missing.md" }),
        );
      });
    });

    describe("moving a folder in one step (目錄整個搬移)", () => {
      test("moves a folder with everything in it, leaving links as written", async (context) => {
        const adapter = await openWith("moveFolder", context, {
          name: "v",
          files: { "日記/a.md": "", "c.md": "[[日記/a]]" },
        });
        const { vault, capabilities } = adapter;
        unwrap(
          await (capabilities.moveFolder ?? panic("no moveFolder"))(
            notePath("日記"),
            notePath("週記"),
          ),
        );
        expect(pathsOf(unwrap(await vault.listTree()))).toEqual(["c.md", "週記", "週記/a.md"]);
        expect(unwrap(await vault.readNote(notePath("c.md"))).text).toBe("[[日記/a]]");
      });
    });

    describe("reading many notes at once (批次讀取)", () => {
      const readMany = async (adapter: VaultAdapter, ...paths: string[]) =>
        unwrap(await (adapter.capabilities.readMany ?? panic("no readMany"))(paths.map(notePath)));

      test("gives each note's text at the version it is listed and read at", async (context) => {
        const adapter = await openWith("readMany", context, {
          name: "v",
          files: { "a.md": "一", "日記/b.md": "二" },
        });
        const { vault } = adapter;
        unwrap(await vault.listTree());
        const { notes, notDownloaded } = await readMany(adapter, "日記/b.md", "a.md");
        const a = unwrap(await vault.readNote(notePath("a.md")));
        expect(notes).toHaveLength(2);
        expect(notes).toContainEqual({ path: "a.md", text: "一", version: a.version });
        expect(notDownloaded).toEqual([]);
      });

      test("gives what was written last, and leaves out what has no text to give", async (context) => {
        const adapter = await openWith("readMany", context, {
          name: "v",
          files: { "a.md": "一", "壞的.md": new Uint8Array([0xff]) },
        });
        const { vault } = adapter;
        unwrap(await vault.listTree());
        const { version } = unwrap(await vault.readNote(notePath("a.md")));
        const written = unwrap(await vault.writeNote(notePath("a.md"), "一改", version));
        const read = await readMany(adapter, "a.md", "壞的.md", "沒有.md");
        expect(read).toEqual({
          notes: [{ path: "a.md", text: "一改", version: { token: written.token } }],
          notDownloaded: [],
        });
      });
    });

    describe("handing a file to the vault's trash (垃圾桶)", () => {
      const trash = async (adapter: VaultAdapter, raw: string, expected: FileVersion) =>
        (adapter.capabilities.trashFile ?? panic("no trashFile"))(notePath(raw), expected);

      test("takes the file out of the vault, its folder left, with no folder for the trash", async (context) => {
        const adapter = await openWith("trashFile", context, {
          name: "v",
          files: { "日記/a.md": "一", "圖.png": new Uint8Array([0xff]) },
        });
        const { vault } = adapter;
        const note = unwrap(await vault.readNote(notePath("日記/a.md")));
        unwrap(await trash(adapter, "日記/a.md", note.version));
        const image = unwrap(await vault.readVersion(notePath("圖.png")));
        unwrap(await trash(adapter, "圖.png", image));

        expect(pathsOf(unwrap(await vault.listTree()))).toEqual(["日記"]);
        expect(failure(await vault.readNote(notePath("日記/a.md")))).toEqual(
          expect.objectContaining({ _tag: "FileNotFound", path: "日記/a.md" }),
        );
      });

      test("leaves a file changed since `expected` alone, with ChangedOutside", async (context) => {
        const adapter = await openWith("trashFile", context, {
          name: "v",
          files: { "a.md": "一" },
        });
        const { vault } = adapter;
        const old = unwrap(await vault.readNote(notePath("a.md"))).version;
        unwrap(await vault.writeNote(notePath("a.md"), "二", old));

        expect(failure(await trash(adapter, "a.md", old))).toEqual(
          expect.objectContaining({ _tag: "ChangedOutside", path: "a.md" }),
        );
        expect(unwrap(await vault.readNote(notePath("a.md"))).text).toBe("二");
      });

      test("fails with FileNotFound when no file is there", async (context) => {
        const adapter = await openWith("trashFile", context, {
          name: "v",
          files: { "a.md": "一" },
        });
        const { version } = unwrap(await adapter.vault.readNote(notePath("a.md")));

        expect(failure(await trash(adapter, "missing.md", version))).toEqual(
          expect.objectContaining({ _tag: "FileNotFound", path: "missing.md" }),
        );
      });
    });
  });
};
