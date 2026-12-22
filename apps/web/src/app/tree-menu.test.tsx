import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const notesIn = (vault: Vault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const notes = () => createMemoryVault({ name: "筆記庫", files: { "想法.md": "# 想法\n" } });

/** The names at the top of the vault, as it lists them now. */
const topNames = async (vault: Vault) => {
  const listed = await vault.listTree();
  if (listed._tag === "Err") return panic("a memory vault lists", listed.error);
  return listed.value.map((entry) => entry.name);
};

describe("the menu of the file tree's blank space", () => {
  test("right-clicking below the last row opens the menu, which acts on the root", async () => {
    const vault = notes();
    await renderApp("/", notesIn(vault));
    await expect.element(page.getByRole("treeitem", { name: "想法.md" })).toBeVisible();
    const tree =
      document.querySelector<HTMLElement>('nav[aria-label="目錄樹"]') ?? panic("no file tree");
    const { height } = tree.getBoundingClientRect();
    await userEvent.click(tree, { button: "right", position: { x: 8, y: height - 8 } });
    await expect.element(page.getByRole("menu", { name: "目錄樹" })).toBeVisible();
    await userEvent.click(page.getByRole("menuitem", { name: "新增目錄" }));
    await expect.element(page.getByRole("textbox", { name: "新的名稱" })).toHaveValue("未命名目錄");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("treeitem", { name: "未命名目錄" })).toBeVisible();
    expect(await topNames(vault)).toEqual(["未命名目錄", "想法.md"]);
  });
});
