import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  addressOf,
  filterPathShown,
  openCommandPalette,
  openVaultOf,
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

const FILES = ["收件匣.md", "projects/搬家/清單.md", "projects/總覽.md", "閱讀/小說.md"];

const goDownTo = (folder: string) => userEvent.click(subfolderChip(folder));
const listed = () => textsOf(".note-list-name");
const nameField = () => page.getByRole("textbox", { name: "筆記名稱" });
const showFileTree = async () => {
  await userEvent.click(page.getByRole("button", { name: "瀏覽目錄…" }));
  await expect.element(page.getByRole("tree", { name: "目錄樹" })).toBeVisible();
};
const closeSidebar = async () => {
  await userEvent.click(page.getByRole("button", { name: "側欄", exact: true }));
  await expect.element(page.getByRole("complementary")).not.toBeInTheDocument();
};

/** Presses ＋ 新增筆記 at the bottom of the sidebar. */
const pressNewNote = () =>
  userEvent.click(
    page.getByRole("complementary").getByRole("button", { name: "新增筆記", exact: true }),
  );

/** Runs 新增筆記 from the command palette. */
const runNewNote = async () => {
  await openCommandPalette();
  await userEvent.keyboard("新增筆記{Enter}");
};

describe.each([
  ["the sidebar's ＋ 新增筆記", pressNewNote],
  ["the command palette's 新增筆記", runNewNote],
])("where %s makes a note", (_, makeNote) => {
  test("in the filter folder, first in the list, which stays narrowed to it; its name to be typed", async () => {
    const { vault, router } = await openVaultOf(FILES, "/n/閱讀/小說.md");
    await goDownTo("projects");
    await expect.poll(listed).toEqual(["清單", "總覽"]);
    await makeNote();
    await expect.poll(() => addressOf(router)).toBe("/n/projects/未命名.md");
    expect(vault.textOf("projects/未命名.md")).toBe("");
    await expect.element(nameField()).toHaveFocus();
    expect(getSelection()?.toString()).toBe("未命名");
    await expect.poll(listed).toEqual(["未命名", "清單", "總覽"]);
    expect(filterPathShown()).toEqual(["全部", "projects"]);
  });

  test("under the first 未命名 name free in the filter folder, whatever is taken elsewhere", async () => {
    const { vault, router } = await openVaultOf([
      "未命名.md",
      "未命名 2.md",
      "projects/未命名.md",
      "projects/搬家/未命名 2.md",
    ]);
    await goDownTo("projects");
    await makeNote();
    await expect.poll(() => addressOf(router)).toBe("/n/projects/未命名 2.md");
    expect(vault.textOf("projects/未命名.md")).toBe("原本的\n");
  });

  test("at the root while the list shows the whole vault, whichever note is open", async () => {
    const { router } = await openVaultOf(FILES, "/n/閱讀/小說.md");
    await expect.poll(listed).toHaveLength(4);
    await makeNote();
    await expect.poll(() => addressOf(router)).toBe("/n/未命名.md");
    await expect.poll(() => listed()[0]).toBe("未命名");
    expect(filterPathShown()).toEqual(["全部"]);
  });

  test("at the root while the sidebar shows the file tree, whatever the filter folder", async () => {
    const { router } = await openVaultOf(FILES);
    await goDownTo("projects");
    await showFileTree();
    await makeNote();
    await expect.poll(() => addressOf(router)).toBe("/n/未命名.md");
  });
});

describe("where 新增筆記 makes a note with the sidebar closed", () => {
  test("in the filter folder when the sidebar was on the note list", async () => {
    const { router } = await openVaultOf(FILES);
    await goDownTo("projects");
    await closeSidebar();
    await runNewNote();
    await expect.poll(() => addressOf(router)).toBe("/n/projects/未命名.md");
  });

  test("at the root when the sidebar was on the file tree", async () => {
    const { router } = await openVaultOf(FILES);
    await goDownTo("projects");
    await showFileTree();
    await closeSidebar();
    await runNewNote();
    await expect.poll(() => addressOf(router)).toBe("/n/未命名.md");
  });
});
