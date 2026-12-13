import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "../core/vault/memory-vault.ts";
import { panic } from "../lib/result/index.ts";
import { renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");

const editor = () =>
  document.querySelector<HTMLElement>("[contenteditable]") ?? panic("no editor on screen");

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
});
