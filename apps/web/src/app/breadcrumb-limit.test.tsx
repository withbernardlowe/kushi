// The most files the menu of a folder in the breadcrumb lists, and its last
// row, which goes on to the file tree (Menu in docs/design-system.md).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  filterPathShown,
  openVaultOf,
  showFileTreeIn,
  subfolderChip,
  textsOf,
  unmountApps,
} from "./testing.tsx";

// Other test files leave theirs behind.
beforeEach(() => localStorage.clear());
afterEach(() => {
  unmountApps();
  localStorage.clear();
});

/** `count` files in `folder`: 1, 2, 3…, the first the last modified. */
const filesIn = (folder: string, count: number, extension = ".md") =>
  Array.from({ length: count }, (_, index) => `${folder}/${index + 1}${extension}`);

/** The breadcrumb's button for the folder `name`. */
const segment = (name: string) =>
  page.getByRole("button", { name: `打開${name}的選單`, exact: true });
const menu = () => page.getByRole("menu");
const items = () => textsOf(".folder-menu [role=menuitem]");
const lastRow = () => menu().getByRole("menuitem", { name: /^還有 / });
const sidebar = () => page.getByRole("complementary");
const tree = () => page.getByRole("tree", { name: "目錄樹" });
const row = (name: string) => tree().getByRole("treeitem", { name, exact: true });
const sidebarToggle = () => page.getByRole("button", { name: "側欄", exact: true });

const openMenuOf = async (name: string) => {
  await userEvent.click(segment(name));
  await expect.element(menu()).toBeVisible();
};

describe("the menu of a folder with many files", () => {
  test("lists 30 files with no last row", async () => {
    await openVaultOf(filesIn("書", 30), "/n/書/1.md");
    await openMenuOf("書");
    expect(items()).toHaveLength(30);
    expect(items().at(-1)).toBe("30.md");
  });

  test("lists 30 of 31 notes, the last row saying one is left, even the note open", async () => {
    await openVaultOf(filesIn("書", 31), "/n/書/31.md");
    await openMenuOf("書");
    expect(items()).toHaveLength(31);
    expect(items().slice(-2)).toEqual(["30.md", "還有 1 篇"]);
    expect(textsOf(".folder-menu [aria-current]")).toEqual([]);
  });

  test("lists other files in the places the notes leave, and every folder", async () => {
    await openVaultOf(
      [...filesIn("書", 28), ...filesIn("書", 5, ".png"), "書/甲/a.md", "書/乙/a.md"],
      "/n/書/1.md",
    );
    await openMenuOf("書");
    expect(items()).toHaveLength(2 + 30 + 1);
    expect(items().slice(-4)).toEqual(["28.md", "1.png", "2.png", "還有 3 個檔案"]);
  });

  test("counts notes and other files together when both are left out", async () => {
    await openVaultOf([...filesIn("書", 32), ...filesIn("書", 2, ".png")], "/n/書/1.md");
    await openMenuOf("書");
    expect(items().slice(-2)).toEqual(["30.md", "還有 4 個檔案"]);
  });
});

describe("the last row of the menu", () => {
  /** 上/書 is below what fits in the sidebar, with 31 notes in it. */
  const FILES = [
    ...filesIn("上/書", 31),
    ...Array.from({ length: 60 }, (_, index) => `上/a${index}/x.md`),
    "收件匣.md",
  ];

  const expectShownInTree = async () => {
    await expect.element(menu()).not.toBeInTheDocument();
    await expect.element(sidebar()).toBeVisible();
    await expect.element(sidebarToggle()).toHaveAttribute("aria-expanded", "true");
    await expect.element(row("上")).toHaveAttribute("aria-expanded", "true");
    await expect.element(row("書")).toHaveAttribute("aria-expanded", "true");
    await expect.element(row("書")).toBeInViewport({ ratio: 1 });
  };

  test.each([
    ["the note list", "open"],
    ["the note list", "closed"],
    ["the file tree", "open"],
    ["the file tree", "closed"],
  ] as const)(
    "shows the folder in the file tree, the sidebar on %s and %s",
    async (view, sidebarState) => {
      if (view === "the file tree") showFileTreeIn("筆記庫");
      localStorage.setItem("kushi-sidebar", sidebarState);
      await openVaultOf(FILES, "/n/上/書/1.md");
      await openMenuOf("書");
      await userEvent.click(lastRow());
      await expectShownInTree();
      await expect.element(row("書")).toHaveFocus();
    },
  );

  test("opens the folders again that were closed by hand", async () => {
    showFileTreeIn("筆記庫");
    await openVaultOf(FILES, "/n/上/書/1.md");
    await userEvent.click(row("上"));
    await expect.element(row("上")).toHaveAttribute("aria-expanded", "false");
    await openMenuOf("書");
    await userEvent.click(lastRow());
    await expectShownInTree();
    await expect.element(row("書")).toHaveFocus();
  });

  test("is reached with the arrow keys, and Enter chooses it", async () => {
    await openVaultOf(FILES, "/n/上/書/1.md");
    await expect.element(segment("書")).toBeVisible();
    segment("書").element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(menu().getByRole("menuitem").first()).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect.element(lastRow()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expectShownInTree();
    await expect.element(row("書")).toHaveFocus();
  });

  test("leaves the sidebar open on the file tree the next time, the filter folder as it was", async () => {
    localStorage.setItem("kushi-sidebar", "open");
    await openVaultOf(FILES, "/n/上/書/1.md");
    await userEvent.click(subfolderChip("上"));
    await expect.poll(filterPathShown).toEqual(["全部", "上"]);
    await userEvent.click(sidebarToggle());
    await openMenuOf("書");
    await userEvent.click(lastRow());
    await expectShownInTree();
    await expect.element(row("書")).toHaveFocus();
    unmountApps();

    await openVaultOf(FILES, "/n/收件匣.md");
    await expect.element(tree()).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "最近修改", exact: true }));
    await expect.poll(filterPathShown).toEqual(["全部", "上"]);
  });
});
