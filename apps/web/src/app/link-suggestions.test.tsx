import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫", "日記本"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");

const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

/** The names the open link suggestions list. */
const suggested = () =>
  Array.from(
    document.querySelectorAll(".kushi-link-suggestions:popover-open [role=option]"),
    (option) => option.textContent,
  );

/** Every file the file tree lists, by path, once its folders are open. */
const treeFiles = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(".sidebar [data-entry-path]:not([aria-expanded])"),
    (row) => row.dataset["entryPath"],
  );

const VAULT = {
  name: "筆記庫",
  files: {
    "寫作.md": "",
    "想法.md": "",
    "附件/aaa.jpeg": "",
    ".obsidian/app.json": "{}",
  },
};

describe("link suggestions in the app", () => {
  test("list the files the file tree lists", async () => {
    const vault = createMemoryVault(VAULT);
    await renderApp("/n/寫作.md", ready(vault));
    await expect.poll(() => editor()).toBeTruthy();
    // Open 附件 in the tree, so it lists every file.
    await userEvent.click(
      document.querySelector<HTMLElement>('[data-entry-path="附件"]') ?? panic("no 附件"),
    );
    await expect.poll(treeFiles).toHaveLength(3);
    editor().focus();
    await userEvent.keyboard("[[[[");
    await expect.poll(suggested).toEqual(expect.arrayContaining(["寫作", "想法", "aaa.jpeg"]));
    expect(suggested()).toHaveLength(3);
  });

  test("show a file added outside Kushi once Kushi lists the vault again on coming back", async () => {
    const vault = createMemoryVault(VAULT);
    await renderApp("/n/寫作.md", ready(vault));
    await expect.poll(editorText).toBe("");
    editor().focus();
    vault.writeOutside("從 Obsidian 來的.md", "");
    window.dispatchEvent(new FocusEvent("focus"));
    await expect
      .poll(() => document.querySelector('[data-entry-path="從 Obsidian 來的.md"]'))
      .not.toBeNull();
    editor().focus();
    await userEvent.keyboard("[[[[Obsidian");
    await expect.poll(suggested).toEqual(["從 Obsidian 來的"]);
  });

  // The only notes Kushi creates for now are conflict copies and notes put back (存回原處).
  test("show a conflict copy Kushi writes as soon as it is written", async () => {
    const vault = createMemoryVault({ name: "日記本", files: { "散步.md": "# 散步\n" } });
    const clock = createManualClock();
    await renderApp("/n/散步.md", ready(vault), { clock });
    await expect.poll(editorText).toBe("# 散步\n");
    vault.writeOutside("散步.md", "# 散步\n在 Obsidian 寫的\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    clock.advance(1000);
    const copy = "散步（Kushi 衝突 12-10 09.05）.md";
    await expect.poll(() => vault.textOf(copy)).toBe("# 新散步\n");
    await expect.poll(editorText).toBe("# 散步\n在 Obsidian 寫的\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}[[[[衝突");
    await expect.poll(suggested).toEqual(["散步（Kushi 衝突 12-10 09.05）"]);
  });
});
