import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import type { VaultEntry } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const notes = () =>
  createMemoryVault({
    name: "筆記庫",
    files: { "想法.md": "# 想法\n", "日記/散步.md": "# 散步\n" },
    folders: ["日記/舊的"],
  });

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

/** Every folder and file of `vault`, one path each, folders ending in `/`, sorted. */
const paths = async (vault: MemoryVault): Promise<string[]> => {
  const listed = await vault.listTree();
  if (listed._tag === "Err") return panic("a memory vault lists", listed.error);
  const flatten = (entries: readonly VaultEntry[]): string[] =>
    entries.flatMap((entry) => [
      entry.kind === "folder" ? `${entry.path}/` : entry.path,
      ...(entry.kind === "folder" ? flatten(entry.children) : []),
    ]);
  return flatten(listed.value).toSorted();
};

const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const nameBox = () => page.getByRole("textbox", { name: "新的名稱" });
/** The path of the focused row of the file tree. */
const focusedRow = () => {
  const element = document.activeElement;
  return element instanceof HTMLElement ? element.dataset["entryPath"] : undefined;
};
/** The file tree's rows and boxes from top to bottom: a row's path, `[box]` for the box. */
const treeLayout = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>('[role="tree"] [data-entry-path], [role="tree"] input'),
    (element) => element.dataset["entryPath"] ?? "[box]",
  );
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");

/** Starts naming a new folder in the folder named `name`, from its menu. */
const newFolderIn = async (name: string) => {
  await userEvent.click(row(name), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "新增目錄" }));
  await expect.element(nameBox()).toHaveFocus();
};

const ALL_AS_BEFORE = ["想法.md", "日記/", "日記/散步.md", "日記/舊的/"];

describe("making a folder from the file tree (新增目錄)", () => {
  test("a folder's menu puts a box first in it, 未命名目錄 all selected", async () => {
    await renderApp("/", ready(notes()));
    await newFolderIn("日記");
    await expect.element(nameBox()).toHaveValue("未命名目錄");
    const box = nameBox().element();
    expect(box instanceof HTMLInputElement && [box.selectionStart, box.selectionEnd]).toEqual([
      0, 5,
    ]);
    expect(treeLayout()).toEqual(["日記", "[box]", "日記/舊的", "日記/散步.md", "想法.md"]);
  });

  test("Enter makes the folder, opens it, and focuses its row; the open note stays", async () => {
    const vault = notes();
    const { router } = await renderApp("/n/想法.md", ready(vault));
    await expect.poll(editorText).toBe("# 想法\n");
    await newFolderIn("日記");
    await userEvent.keyboard("散文{Enter}");
    await expect.element(row("散文")).toHaveAttribute("aria-expanded", "true");
    expect(focusedRow()).toBe("日記/散文");
    expect(await paths(vault)).toEqual([...ALL_AS_BEFORE, "日記/散文/"].toSorted());
    expect(addressOf(router)).toBe("/n/想法.md");
    expect(editorText()).toBe("# 想法\n");
  });

  test.each([
    ["Esc", "{Escape}"],
    ["Enter on a cleared box", "{Backspace}{Enter}"],
  ])("%s makes nothing", async (_, keys) => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await newFolderIn("日記");
    await userEvent.keyboard(keys);
    await expect.poll(() => nameBox().query()).toBeNull();
    expect(focusedRow()).toBe("日記");
    expect(await paths(vault)).toEqual(ALL_AS_BEFORE);
  });

  test("leaving the box makes nothing", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await newFolderIn("日記");
    await userEvent.keyboard("散文");
    await userEvent.click(row("想法.md"));
    await expect.poll(() => nameBox().query()).toBeNull();
    expect(await paths(vault)).toEqual(ALL_AS_BEFORE);
  });

  test.each([
    ["a folder's", "舊的"],
    ["a file's, in another case and width", "散步.MD"],
    ["a folder's, in another width", "ＯＬＤ"],
  ])("a name taken by %s is said under the box, and Enter makes nothing", async (_, name) => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "日記/散步.md": "# 散步\n" },
      folders: ["日記/舊的", "日記/old"],
    });
    await renderApp("/", ready(vault));
    await newFolderIn("日記");
    await userEvent.keyboard(`${name}{Enter}`);
    const taken = name === "舊的" ? "舊的" : name === "ＯＬＤ" ? "old" : "散步.md";
    await expect.element(nameBox()).toHaveAccessibleDescription(`這個目錄裡已經有「${taken}」。`);
    await expect.element(nameBox()).toHaveAttribute("aria-invalid", "true");
    expect(await paths(vault)).toEqual(["日記/", "日記/old/", "日記/散步.md", "日記/舊的/"]);
  });

  test("a name taken outside Kushi meanwhile is said under the box, and nothing is overwritten", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await newFolderIn("日記");
    vault.writeOutside("日記/散文/草稿.md", "# 草稿\n");
    await userEvent.keyboard("散文{Enter}");
    await expect.element(nameBox()).toHaveAccessibleDescription("這個目錄裡已經有「散文」。");
    await expect.element(nameBox()).toHaveFocus();
    expect(vault.textOf("日記/散文/草稿.md")).toBe("# 草稿\n");
    await userEvent.keyboard("{Control>}a{/Control}散文二{Enter}");
    await expect.element(row("散文二")).toBeVisible();
    expect(await paths(vault)).toEqual(
      [...ALL_AS_BEFORE, "日記/散文/", "日記/散文/草稿.md", "日記/散文二/"].toSorted(),
    );
  });

  test("a folder that went meanwhile is said in a notice, and nothing is made", async () => {
    const vault = createMemoryVault({ name: "筆記庫", files: { "日記/散步.md": "# 散步\n" } });
    await renderApp("/", ready(vault));
    await newFolderIn("日記");
    // Outside Kushi, the folder goes and a file takes its name.
    vault.deleteOutside("日記/散步.md");
    vault.writeOutside("日記", "");
    await userEvent.keyboard("散文{Enter}");
    await expect.poll(() => nameBox().query()).toBeNull();
    await expect
      .poll(() => document.querySelector(".notice")?.textContent)
      .toContain("「日記」已經不在原來的位置，「散文」沒有建立。");
    expect(await paths(vault)).toEqual(["日記"]);
  });
});
