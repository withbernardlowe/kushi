import { afterEach, describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const notes = () =>
  fakeVaultSource({
    start: {
      _tag: "Ready",
      vault: createMemoryVault({ name: "筆記庫", files: { "想法.md": "# 想法\n" } }),
    },
  });

describe("the menu of the file tree's blank space", () => {
  test("with no item in it, the browser's own menu comes as usual", async () => {
    await renderApp("/", notes());
    await expect.element(page.getByRole("treeitem", { name: "想法.md" })).toBeVisible();
    const tree =
      document.querySelector<HTMLElement>('nav[aria-label="目錄樹"]') ?? panic("no file tree");
    const { left, bottom } = tree.getBoundingClientRect();
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: left + 4,
      clientY: bottom - 4,
    });
    expect(tree.dispatchEvent(event)).toBe(true);
    expect(page.getByRole("menu").query()).toBeNull();
  });
});
