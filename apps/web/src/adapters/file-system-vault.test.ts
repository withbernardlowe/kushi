import { afterEach, expect, test } from "vitest";
import {
  describeVaultContract,
  notePath,
  type VaultSeed,
} from "@kushi/core/core/vault/vault-contract.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { fileSystemVault } from "./file-system-vault.ts";

// The origin private file system gives real FileSystemDirectoryHandles in
// Chromium and Firefox alike, with no directory picker to click through.
const scratch = async (): Promise<FileSystemDirectoryHandle> =>
  (await navigator.storage.getDirectory()).getDirectoryHandle("vault-tests", { create: true });

afterEach(async () => {
  await (await navigator.storage.getDirectory()).removeEntry("vault-tests", { recursive: true });
});

const folderAt = async (
  root: FileSystemDirectoryHandle,
  segments: readonly string[],
): Promise<FileSystemDirectoryHandle> => {
  let folder = root;
  for (const segment of segments)
    folder = await folder.getDirectoryHandle(segment, { create: true });
  return folder;
};

const writeBytes = async (root: FileSystemDirectoryHandle, path: string, bytes: BufferSource) => {
  const segments = path.split("/");
  const name = segments.pop() ?? panic("empty path");
  const folder = await folderAt(root, segments);
  const writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
  await writable.write(bytes);
  await writable.close();
};

const seedFolder = async (seed: VaultSeed): Promise<FileSystemDirectoryHandle> => {
  const root = await (await scratch()).getDirectoryHandle(seed.name, { create: true });
  for (const [path, content] of Object.entries(seed.files)) {
    await writeBytes(
      root,
      path,
      typeof content === "string" ? new TextEncoder().encode(content) : content,
    );
  }
  for (const folder of seed.folders ?? []) await folderAt(root, folder.split("/"));
  return root;
};

describeVaultContract(async (seed) => fileSystemVault(await seedFolder(seed)));

test("the version is the file's modification time and size", async () => {
  const root = await seedFolder({ name: "v", files: { "a.md": "abc" } });
  const file = await (await root.getFileHandle("a.md")).getFile();
  const result = await fileSystemVault(root).readNote(notePath("a.md"));
  expect(result._tag === "Ok" && result.value.version).toEqual({
    modifiedAt: file.lastModified,
    size: 3,
  });
});
