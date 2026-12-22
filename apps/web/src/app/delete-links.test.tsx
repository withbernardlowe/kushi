import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { VaultAccessFailed } from "@kushi/core/core/vault/index.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { err } from "@kushi/core/lib/result/index.ts";
import { askToDelete, dialog, dialogButton, pressDelete } from "./delete-testing.ts";
import { renderApp, showFileTreeIn, unmountApps, withHeldReads } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const vaultOf = (files: Readonly<Record<string, string>>) =>
  createMemoryVault({ name: "筆記庫", files });

const status = () => dialog().getByRole("status");
const statusText = () => status().query()?.textContent ?? "";
const listed = () =>
  Array.from(document.querySelectorAll("dialog [role=status] li"), (item) => item.textContent);

/** Opens `vault` and the dialog deleting the file named `name`, from its row's menu. */
const openAsking = async (vault: MemoryVault, name: string) => {
  await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault } }));
  await askToDelete(name);
};

describe("checking the links to a file before deleting it", () => {
  test("刪除 waits for the check, which is said, focus staying on 取消", async () => {
    const { vault, hold, releaseReads } = withHeldReads(
      vaultOf({ "想法.md": "", "日記/週一.md": "[[想法]]" }),
    );
    hold();
    await openAsking(vault, "想法.md");
    await expect.poll(statusText).toContain("正在檢查連結…");
    await expect
      .element(dialog())
      .toHaveAccessibleDescription("會移到筆記庫的 .trash 目錄。 正在檢查連結…");
    await expect.element(dialogButton("刪除")).toBeDisabled();
    await expect.element(dialogButton("取消")).toHaveFocus();
    releaseReads();
    await expect.element(dialogButton("刪除")).toBeEnabled();
    await expect.poll(statusText).not.toContain("正在檢查連結…");
    await expect.element(dialogButton("取消")).toHaveFocus();
  });

  test("the notes linking to it are listed with their folders, any kind of link, its own left out", async () => {
    await openAsking(
      vaultOf({
        "想法.md": "[[想法]]",
        "日記/週一.md": "[[想法]] 和 [[想法|點子]]",
        "工作/週報.md": "[那篇](../想法.md)",
        "寫作.md": "![[想法]]",
        "清單.md": "`[[想法]]` [[不存在]]",
      }),
      "想法.md",
    );
    await expect.poll(statusText).toContain("有 3 篇筆記連到它，刪除後這些連結會找不到筆記：");
    expect(listed().toSorted()).toEqual(["寫作", "工作/週報", "日記/週一"].toSorted());
  });

  test("at most 5 are listed, in name order whichever is read first, the rest counted", async () => {
    const linking = [10, 2, 7, 1, 3, 5, 4].map((day) => [`日記/${day}.md`, "[[想法]]"] as const);
    const vault = vaultOf({ "想法.md": "", ...Object.fromEntries(linking) });
    const slowFirst: MemoryVault = {
      ...vault,
      readNote: async (path) => {
        if (path === "日記/1.md") await new Promise((resolve) => setTimeout(resolve, 20));
        return vault.readNote(path);
      },
    };
    await openAsking(slowFirst, "想法.md");
    await expect.poll(statusText).toContain("有 7 篇筆記連到它");
    expect(listed()).toEqual(["日記/1", "日記/2", "日記/3", "日記/4", "日記/5", "還有 2 篇"]);
  });

  test("exactly 5 are all listed, with nothing left to count", async () => {
    const linking = [1, 2, 3, 4, 5].map((day) => [`日記/${day}.md`, "[[想法]]"] as const);
    await openAsking(vaultOf({ "想法.md": "", ...Object.fromEntries(linking) }), "想法.md");
    await expect.poll(statusText).toContain("有 5 篇筆記連到它");
    expect(listed()).toEqual(["日記/1", "日記/2", "日記/3", "日記/4", "日記/5"]);
  });

  test("with none, no warning is shown, only said to screen readers", async () => {
    await openAsking(vaultOf({ "想法.md": "[[想法]]", "清單.md": "" }), "想法.md");
    await expect.element(dialogButton("刪除")).toBeEnabled();
    expect(statusText()).toBe("沒有筆記連到它。");
    expect(document.querySelector(".dialog-warning")).toBeNull();
  });

  test("closing the dialog stops the reading; opening it again checks what is there then", async () => {
    const files = Array.from({ length: 40 }, (_, index) => [`日記/${index}.md`, ""] as const);
    const memory = vaultOf({ "想法.md": "", ...Object.fromEntries(files) });
    let reads = 0;
    const { vault, hold, heldReads, releaseReads } = withHeldReads({
      ...memory,
      readNote: (path) => {
        reads += 1;
        return memory.readNote(path);
      },
    });
    hold();
    await openAsking(vault, "想法.md");
    await expect.poll(heldReads).toBeGreaterThan(0);
    const started = heldReads();
    expect(started).toBeLessThan(40);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => dialog().query()).toBeNull();
    reads = 0;
    releaseReads();
    await expect.poll(() => reads).toBe(started);
    // The memory vault reads in microtasks: any read the check went on to starts before the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads).toBe(started);

    vault.writeOutside("日記/7.md", "[[想法]]");
    await pressDelete();
    await expect.poll(statusText).toContain("有 1 篇筆記連到它");
    expect(listed()).toEqual(["日記/7"]);
  });

  describe("notes that cannot be read", () => {
    const vaultWithTwo = () =>
      vaultOf({ "想法.md": "", "日記/週一.md": "[[想法]]", "日記/週二.md": "[[想法]]" });

    /** `vault`, refusing to read the notes at `paths`. */
    const unreadable = (vault: MemoryVault, paths: readonly string[]): MemoryVault => ({
      ...vault,
      readNote: async (path) =>
        paths.includes(path)
          ? err(new VaultAccessFailed(`cannot read ${path}`))
          : vault.readNote(path),
    });

    test("are counted beside the notes linking there", async () => {
      await openAsking(unreadable(vaultWithTwo(), ["日記/週一.md"]), "想法.md");
      await expect.poll(statusText).toContain("有 1 篇筆記連到它");
      expect(listed()).toEqual(["日記/週二"]);
      expect(statusText()).toContain("有 1 篇筆記讀不到，沒有檢查。");
    });

    test("with no link in the rest, it does not say no note links there, and 刪除 still works", async () => {
      const vault = vaultWithTwo();
      await openAsking(unreadable(vault, ["日記/週一.md", "日記/週二.md"]), "想法.md");
      await expect.poll(statusText).toBe("有 2 篇筆記讀不到，沒有檢查。");
      await expect.element(status().getByText("有 2 篇筆記讀不到，沒有檢查。")).toBeVisible();
      await userEvent.click(dialogButton("刪除"));
      await expect.poll(() => vault.textOf(".trash/想法.md")).toBe("");
    });
  });
});
