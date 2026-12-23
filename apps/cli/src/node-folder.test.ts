import { link, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { match, panic } from "@kushi/core/lib/result/index.ts";
import { sha256Hex } from "@kushi/core/lib/sha256/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import {
  describeHashCacheContract,
  describeLocalFolderContract,
  type LocalFolderSeed,
} from "@kushi/core/sync/local-folder-contract.ts";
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

/** Writes `text` at `name` under `root`, with the folders above it. */
const put = async (root: string, name: string, text: string) => {
  await mkdir(join(root, name, ".."), { recursive: true });
  await writeFile(join(root, name), text);
};

const openSeeded = async (seed: LocalFolderSeed) => {
  const root = await mkdtemp(join(tmpdir(), "kushi-folder-"));
  roots.push(root);
  for (const [name, text] of Object.entries(seed.files)) await put(root, name, text);
  for (const folder of seed.folders ?? []) await mkdir(join(root, folder), { recursive: true });
  return {
    root,
    folder: createNodeLocalFolder(root, { platform: "linux", caseSensitive: true }),
    stored: () => filesUnder(root),
    put: (name: string, text: string) => put(root, name, text),
    peek: (name: string) => readFile(join(root, name), "utf8").catch(() => undefined),
  };
};

describeLocalFolderContract(openSeeded);
describeHashCacheContract(openSeeded);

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

test("a file of the same size is read again once its modification time changed", async () => {
  const { root, folder } = await folderWith({ "a.md": "old" });
  const before = new Date("2026-01-01T00:00:00Z");
  await utimes(join(root, "a.md"), before, before);
  expect(await hashAt(folder, "a.md")).toBe(HASH_OF_OLD);

  // Another program writes as many bytes; only the time tells it apart.
  await writeFile(join(root, "a.md"), "new");
  const after = new Date("2026-01-01T00:00:01Z");
  await utimes(join(root, "a.md"), after, after);

  expect(await hashAt(folder, "a.md")).toBe(sha256Hex(encodeUtf8("new")));
});

test("a listing tells how many files it had to read, for the Diagnostic Log", async () => {
  const { root, folder } = await folderWith({ "a.md": "one", "b.md": "two" });
  expect(folder.lastListing?.()).toBeUndefined();

  await folder.list();
  expect(folder.lastListing?.()).toEqual({ files: 2, hashed: 2 });

  await writeFile(join(root, "b.md"), "three");
  await folder.list();
  expect(folder.lastListing?.()).toEqual({ files: 2, hashed: 1 });
});

test("a listing tells how it gets on, file by file, also when each has to be read", async () => {
  const { root, folder } = await folderWith({});
  for (let index = 0; index < 40; index += 1) await put(root, `${index}.md`, `text ${index}`);
  const seen = [folder.listingProgress?.() ?? panic("no progress")];
  const going = { on: true };

  const listing = folder.list().finally(() => {
    going.on = false;
  });
  while (going.on) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    seen.push(folder.listingProgress?.() ?? panic("no progress"));
  }

  expect((await listing)._tag).toBe("Ok");
  // Not only at the start and the end; and it never goes back, in a later listing neither.
  expect(new Set(seen).size).toBeGreaterThan(10);
  await folder.list();
  seen.push(folder.listingProgress?.() ?? panic("no progress"));
  expect(seen).toEqual(seen.toSorted((one, other) => one - other));
  expect(seen.at(-1)).toBeGreaterThan(seen.at(-2) ?? 0);
});
