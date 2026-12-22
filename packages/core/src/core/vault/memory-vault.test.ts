import { describe, expect, test } from "vitest";
import { createMemoryVault } from "./memory-vault.ts";
import { describeVaultContract, notePath } from "./vault-contract.ts";
import type { VaultEntry } from "./vault.ts";

describeVaultContract(async (seed) => createMemoryVault(seed));

const pathsIn = (entries: readonly VaultEntry[]): string[] =>
  entries.flatMap((entry) =>
    entry.kind === "folder" ? [entry.path, ...pathsIn(entry.children)] : [entry.path],
  );

const listedPaths = async (vault: ReturnType<typeof createMemoryVault>) => {
  const listed = await vault.listTree();
  return listed._tag === "Ok" ? pathsIn(listed.value).toSorted() : [];
};

describe("changes made outside Kushi", () => {
  test("a file written outside is listed and read, in a new folder too", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "a" } });
    vault.writeOutside("新的/b.md", "# b\n");
    expect(await listedPaths(vault)).toEqual(["a.md", "新的", "新的/b.md"]);
    const read = await vault.readNote(notePath("新的/b.md"));
    expect(read._tag === "Ok" && read.value.text).toBe("# b\n");
  });

  test("a file deleted outside is no longer listed, nor its folder once empty", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "a", "舊的/b.md": "b" } });
    vault.deleteOutside("舊的/b.md");
    expect(await listedPaths(vault)).toEqual(["a.md"]);
    expect((await vault.readNote(notePath("舊的/b.md")))._tag).toBe("Err");
  });

  test("a file overwritten outside gets the new text and a new version", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "一" } });
    const before = vault.versionOf("a.md");
    vault.writeOutside("a.md", "外面改的");
    expect(vault.textOf("a.md")).toBe("外面改的");
    expect(vault.versionOf("a.md")).not.toEqual(before);
    const read = await vault.readNote(notePath("a.md"));
    expect(read._tag === "Ok" && read.value.text).toBe("外面改的");
  });
});

test("while writes fail, writing gives VaultAccessFailed and leaves the file as it was", async () => {
  const vault = createMemoryVault({ name: "v", files: { "a.md": "一" } });
  const version = vault.versionOf("a.md") ?? { token: "" };
  vault.failWrites(true);
  const failed = await vault.writeNote(notePath("a.md"), "二", version);
  expect(failed._tag === "Err" && failed.error._tag).toBe("VaultAccessFailed");
  expect(vault.textOf("a.md")).toBe("一");
  vault.failWrites(false);
  const written = await vault.writeNote(notePath("a.md"), "二", version);
  expect(written._tag).toBe("Ok");
  expect(vault.textOf("a.md")).toBe("二");
});

test("a change asked for before the next write lands after Kushi read the file, so that write finds it", async () => {
  const vault = createMemoryVault({ name: "v", files: { "a.md": "一" } });
  const read = await vault.readVersion(notePath("a.md"));
  const version = read._tag === "Ok" ? read.value : { token: "" };
  vault.changeBeforeNextWrite("a.md", "外面改的");
  expect(vault.textOf("a.md")).toBe("一");
  const moved = await vault.moveFile(notePath("a.md"), notePath("b.md"), version);
  expect(moved._tag === "Err" && moved.error._tag).toBe("ChangedOutside");
  expect(vault.textOf("a.md")).toBe("外面改的");
  const again = await vault.readVersion(notePath("a.md"));
  const now = again._tag === "Ok" ? again.value : version;
  expect((await vault.moveFile(notePath("a.md"), notePath("b.md"), now))._tag).toBe("Ok");
  expect(vault.textOf("b.md")).toBe("外面改的");
});

test("a file's modification time is the time the vault's clock gave when it was written", async () => {
  let time = 1000;
  const vault = createMemoryVault({ name: "v", files: { "a.md": "一", "b.md": "二" } }, () => time);
  time = 2000;
  vault.writeOutside("b.md", "二改");
  const listed = await vault.listTree();
  expect(listed._tag === "Ok" && listed.value).toEqual([
    {
      kind: "file",
      name: "a.md",
      path: "a.md",
      modifiedAt: 1000,
      version: vault.versionOf("a.md"),
    },
    {
      kind: "file",
      name: "b.md",
      path: "b.md",
      modifiedAt: 2000,
      version: vault.versionOf("b.md"),
    },
  ]);
});
