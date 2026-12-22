import { describe, expect, test } from "vitest";
import { createMemoryVault } from "./memory-vault.ts";
import { moveToTrash, type Vault } from "./index.ts";
import { notePath } from "./vault-contract.ts";

describe("moving a file into .trash/", () => {
  test("keeps its path from the root and its bytes", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const vault = createMemoryVault({ name: "v", files: { "日記/圖.png": bytes } });
    expect(await moveToTrash(vault, notePath("日記/圖.png"))).toMatchObject({ _tag: "Ok" });
    expect(await vault.readBytes(notePath(".trash/日記/圖.png"))).toMatchObject({ value: bytes });
    expect(vault.versionOf("日記/圖.png")).toBeUndefined();
  });

  test("where the path is taken there, a number goes before the extension, counting up", async () => {
    const vault = createMemoryVault({
      name: "v",
      files: { "想法.md": "新", ".trash/想法.md": "舊", ".trash/想法 2.md": "較舊", README: "讀" },
      folders: [".trash/README"],
    });
    await moveToTrash(vault, notePath("想法.md"));
    await moveToTrash(vault, notePath("README"));
    expect(vault.textOf(".trash/想法.md")).toBe("舊");
    expect(vault.textOf(".trash/想法 2.md")).toBe("較舊");
    expect(vault.textOf(".trash/想法 3.md")).toBe("新");
    expect(vault.textOf(".trash/README 2")).toBe("讀");
  });

  test("a file changed outside just before it moves goes as it is now", async () => {
    const vault = createMemoryVault({ name: "v", files: { "想法.md": "舊" } });
    vault.changeBeforeNextWrite("想法.md", "外面改的");
    await moveToTrash(vault, notePath("想法.md"));
    expect(vault.textOf(".trash/想法.md")).toBe("外面改的");
    expect(vault.textOf("想法.md")).toBeUndefined();
  });

  test("a file no longer there fails with FileNotFound", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "a" } });
    expect(await moveToTrash(vault, notePath("想法.md"))).toMatchObject({
      error: { _tag: "FileNotFound" },
    });
  });

  test("a file in .trash/ where a folder has to be is not taken for the file being gone", async () => {
    const vault: Vault = createMemoryVault({
      name: "v",
      files: { ".trash/日記": "一個檔案", "日記/a.md": "a" },
    });
    expect(await moveToTrash(vault, notePath("日記/a.md"))).toMatchObject({
      error: { _tag: "VaultAccessFailed" },
    });
    expect(await vault.readNote(notePath("日記/a.md"))).toMatchObject({ value: { text: "a" } });
  });
});
