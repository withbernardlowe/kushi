import { describe, expect, test } from "vitest";
import { createMemoryVault } from "../vault/memory-vault.ts";
import { notePath } from "../vault/vault-contract.ts";
import type { NotePath } from "../vault/note-path.ts";
import type { MemoryVault } from "../vault/memory-vault.ts";
import { panic } from "../../lib/result/index.ts";
import { decideSave, openForEditing, restoreNote, saveNote, type SavedNote } from "./note-save.ts";

/** 10 December, 09:05, in local time. */
const at = new Date(2026, 11, 10, 9, 5);

const open = async (vault: MemoryVault, path: NotePath): Promise<SavedNote> => {
  const read = await vault.readNote(path);
  return read._tag === "Ok" ? openForEditing(path, read.value).saved : panic("cannot read");
};

describe("opening a note for editing", () => {
  test("gives the editor the text without a BOM", () => {
    const opened = openForEditing(notePath("a.md"), {
      text: "﻿# 標題\n",
      version: { modifiedAt: 1, size: 12 },
    });
    expect(opened.text).toBe("# 標題\n");
  });
});

describe("the save decision", () => {
  const saved: SavedNote = {
    path: notePath("a.md"),
    bom: false,
    text: "一\r\n二",
    version: { modifiedAt: 1, size: 8 },
  };

  test("writes nothing when the text is what the file holds", () => {
    expect(decideSave(saved, "一\r\n二")).toEqual({ _tag: "Unchanged" });
  });

  test("writes the editor's text when it differs", () => {
    expect(decideSave(saved, "一\r\n二三")).toEqual({ _tag: "Write", text: "一\r\n二三" });
  });

  test("puts the BOM back in front when the file had one", () => {
    expect(decideSave({ ...saved, bom: true }, "改過")).toEqual({
      _tag: "Write",
      text: "﻿改過",
    });
  });
});

describe("saving a note", () => {
  test("writes the new text, and what the file now holds becomes the saved note", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "一\n" } });
    const saved = await open(vault, notePath("a.md"));
    const result = await saveNote(vault, saved, "一\n二\n", at);
    expect(vault.textOf("a.md")).toBe("一\n二\n");
    expect(result).toEqual({
      _tag: "Ok",
      value: {
        _tag: "Saved",
        saved: { ...saved, text: "一\n二\n", version: vault.versionOf("a.md") },
      },
    });
  });

  test("keeps the BOM of a file that had one", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "﻿一\n" } });
    const saved = await open(vault, notePath("a.md"));
    await saveNote(vault, saved, "一\n二\n", at);
    expect(vault.textOf("a.md")).toBe("﻿一\n二\n");
  });

  test("leaves the file alone when nothing changed", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "一\n" } });
    const before = vault.versionOf("a.md");
    const saved = await open(vault, notePath("a.md"));
    const result = await saveNote(vault, saved, "一\n", at);
    expect(result).toEqual({ _tag: "Ok", value: { _tag: "Saved", saved } });
    expect(vault.versionOf("a.md")).toEqual(before);
  });

  test("keeps both when the file changed outside Kushi: the outside version in the note, Kushi's in a conflict copy beside it", async () => {
    const vault = createMemoryVault({ name: "v", files: { "日記/散步.md": "一\n" } });
    const saved = await open(vault, notePath("日記/散步.md"));
    vault.writeOutside("日記/散步.md", "Obsidian 改的\n");
    const result = await saveNote(vault, saved, "Kushi 改的\n", at);
    const copy = "日記/散步（Kushi 衝突 12-10 09.05）.md";
    expect(vault.textOf("日記/散步.md")).toBe("Obsidian 改的\n");
    expect(vault.textOf(copy)).toBe("Kushi 改的\n");
    expect(result).toEqual({
      _tag: "Ok",
      value: {
        _tag: "KeptBoth",
        copy: { path: copy, bom: false, text: "Kushi 改的\n", version: vault.versionOf(copy) },
        saved: {
          path: "日記/散步.md",
          bom: false,
          text: "Obsidian 改的\n",
          version: vault.versionOf("日記/散步.md"),
        },
      },
    });
  });

  test("gives the conflict copy another name when one from the same minute is there", async () => {
    const vault = createMemoryVault({
      name: "v",
      files: { "散步.md": "一\n", "散步（Kushi 衝突 12-10 09.05）.md": "上一次的\n" },
    });
    const saved = await open(vault, notePath("散步.md"));
    vault.writeOutside("散步.md", "Obsidian 改的\n");
    await saveNote(vault, saved, "Kushi 改的\n", at);
    expect(vault.textOf("散步（Kushi 衝突 12-10 09.05）.md")).toBe("上一次的\n");
    expect(vault.textOf("散步（Kushi 衝突 12-10 09.05 2）.md")).toBe("Kushi 改的\n");
  });

  test("keeps a BOM in both: the conflict copy and the note as reloaded", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "\uFEFF一\n" } });
    const saved = await open(vault, notePath("a.md"));
    vault.writeOutside("a.md", "\uFEFF外面\n");
    const result = await saveNote(vault, saved, "Kushi\n", at);
    expect(vault.textOf("a（Kushi 衝突 12-10 09.05）.md")).toBe("\uFEFFKushi\n");
    expect(result._tag === "Ok" && result.value._tag === "KeptBoth" && result.value.saved).toEqual(
      expect.objectContaining({ bom: true, text: "外面\n" }),
    );
  });

  test("fails with VaultAccessFailed, creating nothing, when writes fail", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "一\n" } });
    const saved = await open(vault, notePath("a.md"));
    vault.failWrites(true);
    const result = await saveNote(vault, saved, "二\n", at);
    expect(result._tag === "Err" && result.error._tag).toBe("VaultAccessFailed");
    expect(vault.textOf("a.md")).toBe("一\n");
  });
});

describe("putting back a note deleted or moved outside Kushi (存回原處)", () => {
  test("saving a note no longer there fails with FileNotFound", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "一\n" } });
    const saved = await open(vault, notePath("a.md"));
    vault.deleteOutside("a.md");
    const result = await saveNote(vault, saved, "二\n", at);
    expect(result._tag === "Err" && result.error._tag).toBe("FileNotFound");
  });

  test("creates the note at its path, with its folders, holding the editor's text", async () => {
    const vault = createMemoryVault({ name: "v", files: { "日記/散步.md": "一\n" } });
    const saved = await open(vault, notePath("日記/散步.md"));
    vault.deleteOutside("日記/散步.md");
    const result = await restoreNote(vault, saved, "一\n二\n", at);
    expect(vault.textOf("日記/散步.md")).toBe("一\n二\n");
    expect(result).toEqual({
      _tag: "Ok",
      value: {
        _tag: "Saved",
        saved: { ...saved, text: "一\n二\n", version: vault.versionOf("日記/散步.md") },
      },
    });
  });

  test("puts the BOM back in front when the file had one", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "\uFEFF一\n" } });
    const saved = await open(vault, notePath("a.md"));
    vault.deleteOutside("a.md");
    await restoreNote(vault, saved, "二\n", at);
    expect(vault.textOf("a.md")).toBe("\uFEFF二\n");
  });

  test("keeps both when something is at the path again: the note as it is now, Kushi's in a conflict copy", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "一\n" } });
    const saved = await open(vault, notePath("a.md"));
    vault.deleteOutside("a.md");
    vault.writeOutside("a.md", "搬回來的\n");
    const result = await restoreNote(vault, saved, "Kushi 的\n", at);
    expect(vault.textOf("a.md")).toBe("搬回來的\n");
    expect(vault.textOf("a（Kushi 衝突 12-10 09.05）.md")).toBe("Kushi 的\n");
    expect(result._tag === "Ok" && result.value._tag).toBe("KeptBoth");
  });

  test("fails with VaultAccessFailed, creating nothing, when writes fail", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "一\n" } });
    const saved = await open(vault, notePath("a.md"));
    vault.deleteOutside("a.md");
    vault.failWrites(true);
    const result = await restoreNote(vault, saved, "二\n", at);
    expect(result._tag === "Err" && result.error._tag).toBe("VaultAccessFailed");
    expect(vault.textOf("a.md")).toBeUndefined();
  });
});
