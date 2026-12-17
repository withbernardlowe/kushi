import { link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { match, panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import { describeLocalFolderContract } from "@kushi/core/sync/local-folder-contract.ts";
import { createNodeLocalFolder } from "./node-folder.ts";

const path = (raw: string): NotePath =>
  match(parseNotePath(raw), { Ok: ({ value }) => value, Err: () => panic(`bad path ${raw}`) });

// The SHA-256 of "old" (Node's `crypto.createHash("sha256")`): what the
// mirror last saw, before another program changed the file.
const HASH_OF_OLD = "cba06b5736faf67e54b07b561eae94395e774c517a7d910a54369e1263ccfbd4";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

const folderWith = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "kushi-folder-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
  return { root, folder: createNodeLocalFolder(root, { platform: "linux", caseSensitive: true }) };
};

/** Every file under `dir` outside `.kushi/local`, as text, by its name on disk. */
const filesUnder = async (dir: string): Promise<Record<string, string>> => {
  const found: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const relative = join(entry.parentPath, entry.name).slice(dir.length + 1);
    if (relative.startsWith(".kushi/local/")) continue;
    found[relative] = await readFile(join(dir, relative), "utf8");
  }
  return found;
};

describeLocalFolderContract(async (seed) => {
  const root = await mkdtemp(join(tmpdir(), "kushi-folder-"));
  roots.push(root);
  for (const [name, text] of Object.entries(seed.files)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
  for (const folder of seed.folders ?? []) await mkdir(join(root, folder), { recursive: true });
  return {
    folder: createNodeLocalFolder(root, { platform: "linux", caseSensitive: true }),
    stored: () => filesUnder(root),
  };
});

const hashAt = async (folder: ReturnType<typeof createNodeLocalFolder>, raw: string) => {
  const listed = await folder.list();
  if (listed._tag === "Err") return panic("list failed");
  const entry = listed.value.find((e) => e.path === raw);
  return entry?.kind === "file" ? entry.hash : undefined;
};

test("a write puts a new file in place by rename, never writing into the old one", async () => {
  const { root, folder } = await folderWith({ "a.md": "old" });
  // A second name for the same file: an in-place write would show through it.
  await link(join(root, "a.md"), join(root, "same-inode"));

  const written = await folder.write(path("a.md"), encodeUtf8("new"), await hashAt(folder, "a.md"));

  expect(written._tag).toBe("Ok");
  expect(await readFile(join(root, "a.md"), "utf8")).toBe("new");
  expect(await readFile(join(root, "same-inode"), "utf8")).toBe("old");
  expect(await readdir(join(root, ".kushi", "local", "tmp"))).toEqual([]);
});

test("a write is refused when the file is no longer what the mirror saw", async () => {
  const { root, folder } = await folderWith({ "a.md": "changed by Obsidian" });

  const written = await folder.write(path("a.md"), encodeUtf8("new"), HASH_OF_OLD);

  expect(written._tag === "Err" ? written.error._tag : "Ok").toBe("LocalChanged");
  expect(await readFile(join(root, "a.md"), "utf8")).toBe("changed by Obsidian");
});

test("a name in NFD on disk is listed in NFC, and written to under its NFD name", async () => {
  const nfc = "café.md".normalize("NFC");
  const nfd = "café.md".normalize("NFD");
  const { root, folder } = await folderWith({ [nfd]: "same" });

  const listed = await folder.list();
  const hash = await hashAt(folder, nfc);
  const written = await folder.write(path(nfc), encodeUtf8("edited"), hash);

  expect(listed._tag === "Ok" ? listed.value.map((entry) => entry.path) : listed).toEqual([nfc]);
  expect(written._tag).toBe("Ok");
  expect((await readdir(root)).filter((name) => name !== ".kushi")).toEqual([nfd]);
  expect(await readFile(join(root, nfd), "utf8")).toBe("edited");
});
