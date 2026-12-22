import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { type VaultEntry, VaultAccessFailed } from "@kushi/core/core/vault/index.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const coffee = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const notes = () =>
  createMemoryVault({
    name: "筆記庫",
    files: {
      "想法.md": "# 想法\n",
      "專案/計畫.md": "# 計畫\n",
      "專案/附件/咖啡豆.png": coffee,
      "專案/草稿/第一版.md": "# 第一版\n",
    },
    folders: ["專案/空的", "封存"],
  });

/** Every folder and file of `vault`, one path each, sorted. */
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

/** A row of the file tree, by its name. */
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const moveDialog = () => page.getByRole("dialog");
const filterBox = () => moveDialog().getByRole("combobox");
const listedFolders = () =>
  Array.from(
    document.querySelectorAll("dialog[open] [role=option]"),
    (option) => option.querySelector(".move-dialog-folder")?.textContent,
  );
const focusedRow = () => {
  const element = document.activeElement;
  return element instanceof HTMLElement ? element.dataset["entryPath"] : undefined;
};
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const breadcrumb = () => document.querySelector(".breadcrumb")?.textContent;
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");

/** Opens the dialog to move the row named `name`, from its menu (右鍵選單). */
const moveFromMenu = async (name: string) => {
  await userEvent.click(row(name), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
  await expect.element(filterBox()).toHaveFocus();
};

/** The folder at `專案` moved or renamed to `to`: everything in it, empty folders too. */
const movedProject = (to: string) =>
  [
    "想法.md",
    "封存/",
    `${to}/`,
    `${to}/計畫.md`,
    `${to}/附件/`,
    `${to}/附件/咖啡豆.png`,
    `${to}/草稿/`,
    `${to}/草稿/第一版.md`,
    `${to}/空的/`,
  ].toSorted();

describe("renaming a folder", () => {
  test("with F2 moves everything in it, empty folders and files that are not notes too", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("專案"));
    await userEvent.click(row("專案"));
    await userEvent.keyboard("{F2}");
    const box = page.getByRole("textbox", { name: "新的名稱" });
    await expect.element(box).toHaveValue("專案");
    await userEvent.keyboard("工作{Enter}");
    await expect.poll(() => paths(vault)).toEqual(movedProject("工作"));
    expect(vault.textOf("工作/草稿/第一版.md")).toBe("# 第一版\n");
    expect(vault.sizeOf("工作/附件/咖啡豆.png")).toBe(4);
    await expect.poll(focusedRow).toBe("工作");
  });

  test("from its menu, the whole name selected, a name with a dot too", async () => {
    const vault = createMemoryVault({ name: "筆記庫", files: { "v1.2/a.md": "" } });
    await renderApp("/", ready(vault));
    await userEvent.click(row("v1.2"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
    await userEvent.keyboard("v2{Enter}");
    await expect.poll(() => paths(vault)).toEqual(["v2/", "v2/a.md"]);
  });

  test("to a name taken in its folder is said, and nothing moves", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("專案"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
    await userEvent.keyboard("封存");
    await expect.element(page.getByText("這個目錄裡已經有「封存」。")).toBeVisible();
    await userEvent.keyboard("{Enter}{Escape}");
    expect(await paths(vault)).toEqual(movedProject("專案"));
  });
});

describe("moving a folder", () => {
  test("to another folder moves everything in it there", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("專案");
    await userEvent.keyboard("封存{Enter}");
    await expect
      .poll(() => paths(vault))
      .toEqual(
        [
          "想法.md",
          "封存/",
          "封存/專案/",
          "封存/專案/計畫.md",
          "封存/專案/附件/",
          "封存/專案/附件/咖啡豆.png",
          "封存/專案/草稿/",
          "封存/專案/草稿/第一版.md",
          "封存/專案/空的/",
        ].toSorted(),
      );
    await expect.poll(focusedRow).toBe("封存/專案");
  });

  test("its row's menu is named for a folder", async () => {
    await renderApp("/", ready(notes()));
    await userEvent.click(row("專案"), { button: "right" });
    await expect.element(page.getByRole("menu", { name: "目錄" })).toBeVisible();
  });

  test("never lists the folder itself or a folder inside it as where to go", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("專案");
    expect(listedFolders()).toEqual(["/", "封存"]);
  });

  test("that fails says so, and rewrites no link", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "想法.md": "[[專案/計畫]]\n", "專案/計畫.md": "" },
      folders: ["封存"],
    });
    await renderApp("/", ready(vault));
    vault.failWrites(true);
    await moveFromMenu("專案");
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(noticeText).toContain("「專案」沒有搬移。");
    expect(vault.textOf("想法.md")).toBe("[[專案/計畫]]\n");
    expect(vault.textOf("專案/計畫.md")).toBe("");
  });
});

describe("a folder move that stops partway", () => {
  /** `vault`, failing to move the file at `path`, as if access to it were lost. */
  const failingMoveOf = (vault: MemoryVault, path: string): MemoryVault => ({
    ...vault,
    moveFile: async (from, to, expected) =>
      from === path
        ? err(new VaultAccessFailed(`cannot move ${from}`))
        : vault.moveFile(from, to, expected),
  });

  test("rewrites the links to the files that moved, lists the vault again and says which file stayed", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: {
        "想法.md": "[[專案/第1章]] [[專案/第2章]]\n",
        "專案/第1章.md": "",
        "專案/第2章.md": "",
      },
      folders: ["封存"],
    });
    await renderApp("/", ready(failingMoveOf(vault, "專案/第2章.md")));
    await moveFromMenu("專案");
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(noticeText).toContain("「專案」只搬了一部分");
    expect(noticeText()).toContain("「第2章」沒有搬過去");
    await expect.poll(() => vault.textOf("想法.md")).toBe("[[封存/專案/第1章]] [[專案/第2章]]\n");
    expect(noticeText()).toContain("更新了 1 篇筆記的連結。");
    expect(await paths(vault)).toEqual(
      ["想法.md", "封存/", "封存/專案/", "封存/專案/第1章.md", "專案/", "專案/第2章.md"].toSorted(),
    );
    await userEvent.click(row("封存"));
    await expect
      .poll(() => document.querySelector('[data-entry-path="封存/專案"]') !== null)
      .toBe(true);
  });
});

describe("links to and from a folder that moves", () => {
  test("all of its moves are one move: a name another file would take is written as a path", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: {
        "想法.md": "[[計畫|下一步]] ![[咖啡豆.png|300]]\n",
        "專案/計畫.md": "",
        "專案/附件/咖啡豆.png": coffee,
        "其他/舊的/計畫.md": "",
      },
      folders: ["封存/深處"],
    });
    await renderApp("/", ready(vault));
    await moveFromMenu("專案");
    // Deeper than 其他/舊的/計畫.md, 專案/計畫.md no longer wins the name.
    await userEvent.keyboard("深處{Enter}");
    await expect
      .poll(() => vault.textOf("想法.md"))
      .toBe("[[封存/深處/專案/計畫|下一步]] ![[咖啡豆.png|300]]\n");
    await expect.poll(noticeText).toBe("更新了 1 篇筆記的連結。");
  });

  test("a note outside linking to files inside by their paths is rewritten", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: {
        "想法.md": "[[專案/計畫|計畫]] ![[專案/附件/咖啡豆.png|300]] [計畫](專案/計畫.md)\n",
        "專案/計畫.md": "",
        "專案/附件/咖啡豆.png": coffee,
      },
      folders: ["封存"],
    });
    await renderApp("/", ready(vault));
    await moveFromMenu("專案");
    await userEvent.keyboard("封存{Enter}");
    await expect
      .poll(() => vault.textOf("想法.md"))
      .toBe(
        "[[封存/專案/計畫|計畫]] ![[封存/專案/附件/咖啡豆.png|300]] [計畫](封存/專案/計畫.md)\n",
      );
    await expect.poll(noticeText).toBe("更新了 1 篇筆記的連結。");
  });

  test("a note inside linking outside by a relative path is rewritten from its new place", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: {
        "想法.md": "",
        "專案/計畫.md": "[想法](../想法.md) 和 [[../想法]]\n",
      },
      folders: ["封存"],
    });
    await renderApp("/", ready(vault));
    await moveFromMenu("專案");
    await userEvent.keyboard("封存{Enter}");
    await expect
      .poll(() => vault.textOf("封存/專案/計畫.md"))
      .toBe("[想法](../../想法.md) 和 [[../../想法]]\n");
  });
});

describe("after a folder moves", () => {
  test("it stays open where it was open, with the folders open inside it", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("專案"));
    await userEvent.click(row("草稿"));
    await moveFromMenu("專案");
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(() => vault.textOf("封存/專案/草稿/第一版.md")).toBe("# 第一版\n");
    await expect.element(row("專案")).toHaveAttribute("aria-expanded", "true");
    await expect.element(row("草稿")).toHaveAttribute("aria-expanded", "true");
    await expect.element(row("附件")).toHaveAttribute("aria-expanded", "false");
    await expect.element(row("第一版.md")).toBeVisible();
  });

  test("the open note in it goes on at its new path", async () => {
    const vault = notes();
    const { router } = await renderApp("/n/專案/草稿/第一版.md", ready(vault));
    await expect.poll(editorText).toBe("# 第一版\n");
    await userEvent.click(row("專案"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
    await userEvent.keyboard("工作{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/工作/草稿/第一版.md");
    await expect.poll(breadcrumb).toContain("工作");
    await expect.poll(editorText).toBe("# 第一版\n");
    await expect.element(row("第一版.md")).toHaveAttribute("aria-current", "page");
    expect(vault.textOf("工作/草稿/第一版.md")).toBe("# 第一版\n");
  });
});
