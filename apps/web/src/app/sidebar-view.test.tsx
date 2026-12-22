import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { DroppedEntry } from "../adapters/dropped-entries.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { dragEvent, drop, droppedFile, noteListElement } from "./drop-testing.ts";
import { addressOf, renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

/** A file named `name` dropped from the computer whose content cannot be read before `ready`. */
const slowFile = (name: string, ready: Promise<void>): DroppedEntry => {
  const file = droppedFile(name, "新的");
  return {
    isFile: true,
    isDirectory: false,
    name,
    file: (success, failure) => {
      void ready.then(() => {
        if (file.isFile) file.file(success, failure);
      });
    },
  };
};

const vaultNamed = (name: string) =>
  createMemoryVault({ name, files: { "專案/路線圖.md": "# 路線圖\n", "收件匣.md": "" } });

const open = (vault: Vault = vaultNamed("工作"), path = "/") =>
  renderApp(path, fakeVaultSource({ start: { _tag: "Ready", vault } }));

const list = () => page.getByRole("navigation", { name: "筆記清單" });
const tree = () => page.getByRole("tree", { name: "目錄樹" });
const sidebarButton = (name: string) =>
  page.getByRole("complementary").getByRole("button", { name, exact: true });
const browseFolders = () => sidebarButton("瀏覽目錄…");
const recentlyModified = () => sidebarButton("最近修改");

describe("switching the sidebar between the note list and the file tree", () => {
  test("瀏覽目錄… shows the file tree in place of the list, 最近修改 the list again", async () => {
    const { router } = await open(undefined, "/n/收件匣.md");
    await expect.element(list()).toBeVisible();
    await expect.element(recentlyModified()).not.toBeInTheDocument();

    await userEvent.click(browseFolders());
    await expect.element(tree()).toBeVisible();
    await expect.element(list()).not.toBeInTheDocument();
    await expect.element(browseFolders()).not.toBeInTheDocument();
    await expect.element(sidebarButton("新增筆記")).toBeVisible();

    await userEvent.click(recentlyModified());
    await expect.element(list()).toBeVisible();
    await expect.element(tree()).not.toBeInTheDocument();
    await expect.element(browseFolders()).toBeVisible();
    expect(addressOf(router)).toBe("/n/收件匣.md");
  });

  test("from the keyboard, the focus goes to the button that switches back", async () => {
    await open();
    await expect.element(list()).toBeVisible();
    expect(browseFolders().element()).not.toBe(document.activeElement);
    browseFolders().element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(recentlyModified()).toHaveFocus();
    // The tree comes right after it.
    await userEvent.tab();
    await expect.element(page.getByRole("treeitem", { name: "專案" })).toHaveFocus();
    await userEvent.tab({ shift: true });
    await userEvent.keyboard("{Enter}");
    await expect.element(browseFolders()).toHaveFocus();
  });

  test("the choice is kept for each vault, and does not take the focus when the vault opens", async () => {
    await open();
    await userEvent.click(browseFolders());
    await expect.element(tree()).toBeVisible();
    unmountApps();

    await open();
    await expect.element(tree()).toBeVisible();
    expect(document.activeElement).toBe(document.body);
    unmountApps();

    await open(vaultNamed("日記"));
    await expect.element(list()).toBeVisible();
    unmountApps();

    await open();
    await userEvent.click(recentlyModified());
    unmountApps();
    await open();
    await expect.element(list()).toBeVisible();
  });
});

describe("the folders open in the file tree (展開狀態), switched to the note list and back", () => {
  const folder = (name: string) => page.getByRole("treeitem", { name, exact: true });
  const expanded = (value: "true" | "false") => ["aria-expanded", value] as const;

  test("a folder above the open note closed by hand stays closed", async () => {
    await open(undefined, "/n/專案/路線圖.md");
    await userEvent.click(browseFolders());
    await expect.element(folder("專案")).toHaveAttribute(...expanded("true"));
    await userEvent.click(folder("專案"));
    await expect.element(folder("專案")).toHaveAttribute(...expanded("false"));

    await userEvent.click(recentlyModified());
    await expect.element(list()).toBeVisible();
    await userEvent.click(browseFolders());
    await expect.element(folder("專案")).toHaveAttribute(...expanded("false"));
  });

  test("a note opened from the list has the folders above it open, opened before or not", async () => {
    const { router } = await open(undefined, "/n/專案/路線圖.md");
    await userEvent.click(browseFolders());
    await userEvent.click(folder("專案"));
    await userEvent.click(recentlyModified());

    await userEvent.click(list().getByRole("link", { name: /^收件匣/ }));
    await expect.poll(() => addressOf(router)).toBe("/n/收件匣.md");
    await userEvent.click(list().getByRole("link", { name: /^路線圖/ }));
    await expect.poll(() => addressOf(router)).toBe("/n/專案/路線圖.md");
    await userEvent.click(browseFolders());
    await expect.element(folder("專案")).toHaveAttribute(...expanded("true"));
  });

  test("notes opened from the list open no folder until the file tree shows", async () => {
    const { router } = await open(undefined, "/n/專案/路線圖.md");
    await userEvent.click(list().getByRole("link", { name: /^收件匣/ }));
    await expect.poll(() => addressOf(router)).toBe("/n/收件匣.md");
    await userEvent.click(browseFolders());
    await expect.element(folder("專案")).toHaveAttribute(...expanded("false"));
  });

  test("a folder renamed while the list shows stays open under its new name", async () => {
    const vault = vaultNamed("工作");
    const gate = Promise.withResolvers<void>();
    const held: Vault = {
      ...vault,
      moveFile: async (...move) => {
        await gate.promise;
        return vault.moveFile(...move);
      },
    };
    await open(held);
    await userEvent.click(browseFolders());
    await userEvent.click(folder("專案"));
    await expect.element(folder("專案")).toHaveAttribute(...expanded("true"));
    folder("專案").element().focus();
    await userEvent.keyboard("{F2}作品{Enter}");
    await userEvent.click(recentlyModified());
    gate.resolve();
    await expect
      .element(list().getByRole("link", { name: /^路線圖/ }))
      .toHaveAttribute("title", "作品/路線圖");
    await userEvent.click(browseFolders());
    await expect.element(folder("作品")).toHaveAttribute(...expanded("true"));
  });

  test("a folder imported into while the list shows is open", async () => {
    await open();
    await userEvent.click(browseFolders());
    await expect.element(folder("專案")).toHaveAttribute(...expanded("false"));
    const ready = Promise.withResolvers<void>();
    drop(folder("專案").element(), [slowFile("新.md", ready.promise)]);
    await userEvent.click(recentlyModified());
    await expect.element(list()).toBeVisible();
    ready.resolve();
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "匯入" }));
    await expect.element(list().getByRole("link", { name: /^新 / })).toBeVisible();
    await userEvent.click(browseFolders());
    await expect.element(folder("專案")).toHaveAttribute(...expanded("true"));
  });
});

describe("importing by dropping files on the note list", () => {
  const label = () => page.getByText("匯入到「工作」");

  test("the whole list is lit and says the vault's name; the drop goes to the root once confirmed", async () => {
    const vault = vaultNamed("工作");
    await open(vault);
    await expect.element(list().getByRole("link", { name: /^路線圖/ })).toBeVisible();
    // On a note in a folder too: the list has no folders to drop on.
    const row = list()
      .getByRole("link", { name: /^路線圖/ })
      .element();
    row.dispatchEvent(dragEvent("dragenter", [droppedFile("新.md")]));
    row.dispatchEvent(dragEvent("dragover", [droppedFile("新.md")]));
    await expect.element(label()).toBeVisible();
    await expect.element(list()).toHaveAttribute("data-drop-target");
    row.dispatchEvent(dragEvent("drop", [droppedFile("新.md", "新的")]));

    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByRole("heading"))
      .toHaveTextContent("把「新.md」匯入「工作」？");
    await expect.element(label()).not.toBeInTheDocument();
    await expect.element(list()).not.toHaveAttribute("data-drop-target");
    await userEvent.click(dialog.getByRole("button", { name: "匯入" }));
    await expect.element(page.getByText("已把 1 篇筆記匯入「工作」。")).toBeVisible();
    expect(vault.textOf("新.md")).toBe("新的");
    await expect.element(list().getByRole("link", { name: /^新 / })).toBeVisible();
    await expect.element(tree()).not.toBeInTheDocument();
  });

  test("the blank part below the last note takes the drop", async () => {
    await open();
    await expect.element(list().getByRole("link", { name: /^路線圖/ })).toBeVisible();
    const body = document.querySelector(".sidebar-body")?.getBoundingClientRect();
    const shown = noteListElement().getBoundingClientRect();
    expect(shown.height).toBeGreaterThan((body?.height ?? Infinity) - 20);
  });

  test("dragged out again, or carrying no files, the list is not lit", async () => {
    await open();
    await expect.element(list()).toBeVisible();
    noteListElement().dispatchEvent(dragEvent("dragenter", [droppedFile("新.md")]));
    await expect.element(label()).toBeVisible();
    noteListElement().dispatchEvent(dragEvent("dragleave", []));
    await expect.element(label()).not.toBeInTheDocument();
    const link = dragEvent("dragover", [], ["text/uri-list"]);
    noteListElement().dispatchEvent(link);
    expect(link.defaultPrevented).toBe(false);
  });

  test("scrolled down, the list still shows where the drop goes", async () => {
    const files = Object.fromEntries(Array.from({ length: 80 }, (_, n) => [`筆記 ${n}.md`, ""]));
    await open(createMemoryVault({ name: "工作", files }));
    await expect.element(list().getByRole("link").first()).toBeVisible();
    document.querySelector(".sidebar-body")?.scrollTo(0, 600);
    noteListElement().dispatchEvent(dragEvent("dragover", [droppedFile("新.md")]));
    await expect.element(label()).toBeInViewport();
  });

  test("switched to the file tree while the drop is read, the confirmation still comes", async () => {
    await open();
    await expect.element(list()).toBeVisible();
    const given = Promise.withResolvers<void>();
    drop(noteListElement(), [slowFile("新.md", given.promise)]);
    await userEvent.click(browseFolders());
    await expect.element(tree()).toBeVisible();
    given.resolve();
    await expect.element(page.getByRole("dialog")).toBeVisible();
  });
});
