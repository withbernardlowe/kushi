import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { DroppedEntry } from "../adapters/dropped-entries.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import type { VaultEntry } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

/** A file dropped from the computer, as `webkitGetAsEntry()` gives one. */
const droppedFile = (name: string, content = ""): DroppedEntry => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (success) => success(new File([content], name)),
});

/** A folder dropped from the computer; its reader gives everything, then nothing. */
const droppedFolder = (name: string, children: readonly DroppedEntry[]): DroppedEntry => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader: () => {
    let given = false;
    return {
      readEntries: (success) => {
        const batch = given ? [] : [...children];
        given = true;
        setTimeout(() => success(batch), 0);
      },
    };
  },
});

/** `aaa/` holding an empty `bbb/` and `ccc.md`. */
const aaa = () =>
  droppedFolder("aaa", [droppedFolder("bbb", []), droppedFile("ccc.md", "# ccc\n")]);

/**
 * A drag event as the browser sends one for files from Finder: its
 * DataTransfer says `Files`, and each item gives its entry.
 */
const dragEvent = (
  type: "dragenter" | "dragover" | "dragleave" | "drop",
  entries: readonly DroppedEntry[],
  types: readonly string[] = ["Files"],
) => {
  const event = new DragEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types,
      dropEffect: "none",
      items: entries.map((entry) => ({ kind: "file", webkitGetAsEntry: () => entry })),
    },
  });
  return event;
};

const rowElement = (name: string): Element =>
  Array.from(document.querySelectorAll("[data-entry-path]")).find(
    (element) => element.getAttribute("title") === name,
  ) ?? panic(`no row named ${name}`);

const blankOfTree = (): Element => document.querySelector(".file-tree") ?? panic("no file tree");

/** Drags `entries` over `target` and drops them there. */
const drop = (target: Element, entries: readonly DroppedEntry[]) => {
  target.dispatchEvent(dragEvent("dragenter", entries));
  target.dispatchEvent(dragEvent("dragover", entries));
  target.dispatchEvent(dragEvent("drop", entries));
};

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

const dialog = () => page.getByRole("dialog");
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");

const work = () =>
  createMemoryVault({ name: "工作", files: { "專案/路線圖.md": "# 路線圖\n", "收件匣.md": "" } });

describe("importing by dropping files on the file tree", () => {
  test("a folder dropped on a folder goes into it, structure and empty folders kept, after a confirmation", async () => {
    const vault = work();
    await renderApp("/", ready(vault));
    await expect.element(page.getByRole("treeitem", { name: "專案" })).toBeVisible();

    rowElement("專案").dispatchEvent(dragEvent("dragenter", [aaa()]));
    rowElement("專案").dispatchEvent(dragEvent("dragover", [aaa()]));
    await expect.element(page.getByText("匯入到「專案」")).toBeVisible();
    rowElement("專案").dispatchEvent(dragEvent("drop", [aaa()]));

    await expect.element(dialog()).toBeVisible();
    await expect
      .element(dialog().getByRole("heading"))
      .toHaveTextContent("把「aaa」匯入「工作」？");
    await expect.element(dialog().getByText("工作 / 專案")).toBeVisible();
    await expect.element(dialog().getByText("1 篇")).toBeVisible();
    await expect.element(dialog().getByText("0 個")).toBeVisible();
    await expect.element(dialog().getByText("6 B")).toBeVisible();
    await expect
      .element(
        dialog().getByText(/這是一次性的複製。匯入之後，電腦上的「aaa」目錄不會再跟「工作」連動/),
      )
      .toBeVisible();
    expect(await paths(vault)).not.toContain("專案/aaa/");

    await userEvent.click(dialog().getByRole("button", { name: "匯入" }));
    await expect.poll(() => paths(vault)).toContain("專案/aaa/ccc.md");
    expect(await paths(vault)).toEqual(
      [
        "收件匣.md",
        "專案/",
        "專案/aaa/",
        "專案/aaa/bbb/",
        "專案/aaa/ccc.md",
        "專案/路線圖.md",
      ].toSorted(),
    );
    expect(vault.textOf("專案/aaa/ccc.md")).toBe("# ccc\n");
    await expect.poll(noticeText).toBe("已把 1 篇筆記匯入「專案」。");
    await expect.element(page.getByRole("treeitem", { name: "aaa" })).toBeVisible();
  });

  test("dropped on the blank part of the tree, files go to the root", async () => {
    const vault = work();
    await renderApp("/", ready(vault));
    await expect.element(page.getByRole("treeitem", { name: "專案" })).toBeVisible();
    drop(blankOfTree(), [droppedFile("新.md", "新的"), droppedFile("圖.png", "PNG")]);
    await expect
      .element(dialog().getByRole("heading"))
      .toHaveTextContent("把「新.md」等 2 項匯入「工作」？");
    await expect.element(dialog().getByText("工作", { exact: true })).toBeVisible();
    await userEvent.click(dialog().getByRole("button", { name: "匯入" }));
    await expect.poll(noticeText).toBe("已把 1 篇筆記和 1 個其他檔案匯入「工作」。");
    expect(vault.textOf("新.md")).toBe("新的");
    expect(vault.textOf("圖.png")).toBe("PNG");
  });

  test("a file with the same content is skipped; one with other content goes in under a new name", async () => {
    const vault = createMemoryVault({
      name: "工作",
      files: { "aaa/same.md": "一樣", "aaa/ccc.md": "原本的" },
    });
    await renderApp("/", ready(vault));
    await expect.element(page.getByRole("treeitem", { name: "aaa" })).toBeVisible();
    drop(blankOfTree(), [
      droppedFolder("aaa", [droppedFile("same.md", "一樣"), droppedFile("ccc.md", "新的")]),
    ]);
    await userEvent.click(dialog().getByRole("button", { name: "匯入" }));
    await expect
      .poll(noticeText)
      .toMatch(
        /^已把 1 篇筆記匯入「工作」。1 篇和已有的筆記同名但內容不同，另存成「…（匯入 \d\d-\d\d \d\d\.\d\d）」。$/,
      );
    expect(vault.textOf("aaa/ccc.md")).toBe("原本的");
    expect(vault.textOf("aaa/same.md")).toBe("一樣");
    const copies = (await paths(vault)).filter((path) => path.startsWith("aaa/ccc（匯入 "));
    expect(copies).toHaveLength(1);
    expect(vault.textOf(copies[0] ?? "")).toBe("新的");
  });

  test("leaves out what the vault's excluded paths say, and says so in the confirmation", async () => {
    const vault = createMemoryVault({
      name: "工作",
      files: { "收件匣.md": "", ".kushi/ignore": "*.tmp\n.obsidian/\n" },
    });
    await renderApp("/", ready(vault));
    await expect.element(page.getByRole("treeitem", { name: "收件匣.md" })).toBeVisible();
    drop(blankOfTree(), [
      droppedFolder("筆記", [
        droppedFolder(".obsidian", [droppedFile("workspace.json")]),
        droppedFile("暫存.tmp"),
        droppedFile("a.md", "a"),
      ]),
    ]);
    await expect.element(dialog().getByText("2 個")).toBeVisible();
    await expect.element(dialog().getByText(".obsidian/　暫存.tmp")).toBeVisible();
    await userEvent.click(dialog().getByRole("button", { name: "匯入" }));
    await expect.poll(() => paths(vault)).toContain("筆記/a.md");
    expect((await paths(vault)).filter((path) => path.startsWith("筆記/"))).toEqual([
      "筆記/",
      "筆記/a.md",
    ]);
  });

  test("the folder it goes to can be changed in the confirmation", async () => {
    const vault = work();
    await renderApp("/", ready(vault));
    await expect.element(page.getByRole("treeitem", { name: "專案" })).toBeVisible();
    drop(blankOfTree(), [aaa()]);
    await userEvent.click(dialog().getByRole("button", { name: "更改" }));
    const folder = dialog().getByRole("combobox", { name: "放到" });
    await userEvent.selectOptions(folder, "工作 / 專案");
    await expect.element(folder).toHaveValue("專案");
    await userEvent.click(dialog().getByRole("button", { name: "匯入" }));
    await expect.poll(() => paths(vault)).toContain("專案/aaa/ccc.md");
  });

  test("取消 closes the confirmation and imports nothing", async () => {
    const vault = work();
    await renderApp("/", ready(vault));
    await expect.element(page.getByRole("treeitem", { name: "專案" })).toBeVisible();
    const before = await paths(vault);
    drop(blankOfTree(), [aaa()]);
    await userEvent.click(dialog().getByRole("button", { name: "取消" }));
    await expect.element(dialog()).not.toBeInTheDocument();
    expect(await paths(vault)).toEqual(before);
  });

  test("a drag that carries no files (a link, text) is not taken for an import", async () => {
    const vault = work();
    await renderApp("/", ready(vault));
    await expect.element(page.getByRole("treeitem", { name: "專案" })).toBeVisible();
    const over = dragEvent("dragover", [], ["text/uri-list"]);
    rowElement("專案").dispatchEvent(over);
    expect(over.defaultPrevented).toBe(false);
    expect(document.body.textContent).not.toContain("匯入到");
  });
});
