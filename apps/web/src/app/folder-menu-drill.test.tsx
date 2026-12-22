// Going down into the folders of the menu a folder in the breadcrumb opens
// (可以往下鑽的選單, under Menu in docs/design-system.md).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import { match, panic } from "@kushi/core/lib/result/index.ts";
import { mouse } from "../editor/view/testing.ts";
import {
  addressOf,
  filterPathShown,
  openVaultOf,
  showFileTreeIn,
  textsOf,
  unmountApps,
} from "./testing.tsx";

// Other test files leave theirs behind.
beforeEach(() => localStorage.clear());
afterEach(() => {
  unmountApps();
  localStorage.clear();
});

/** The first the last modified. */
const FILES = [
  "專案/企劃.md",
  "專案/Kushi/設計.md",
  "專案/Kushi/筆記/第二版/草稿.md",
  "專案/Kushi/筆記/想法.md",
  "專案/讀書會/書單.md",
];

/** The breadcrumb's button for the folder 專案. */
const segment = () => page.getByRole("button", { name: "打開專案的選單", exact: true });
const menu = (name: string) => page.getByRole("menu", { name, exact: true });
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
/** The line at the top of the menu. */
const caption = () => textsOf(".folder-menu-caption");
/** What the menu lists, the line at its top left out. */
const items = () => textsOf(".folder-menu [role=menuitem]:not(.folder-menu-caption)");

const notePath = (raw: string): NotePath =>
  match(parseNotePath(raw), { Ok: ({ value }) => value, Err: () => panic(`bad path ${raw}`) });
/** The vault listed again, as when the person comes back to Kushi. */
const comeBack = () => window.dispatchEvent(new Event("focus"));

describe("going down in the menu of a folder in the breadcrumb", () => {
  test("a folder chosen takes the menu's place, however far down, the focus on its first item", async () => {
    await openVaultOf(FILES, "/n/專案/企劃.md");
    await userEvent.click(segment());
    await expect.element(menu("專案裡")).toBeVisible();
    await userEvent.click(item("Kushi"));
    await expect.element(menu("Kushi裡")).toBeVisible();
    expect(caption()).toEqual(["‹Kushi裡"]);
    expect(items()).toEqual(["▸筆記", "設計.md"]);
    await expect.element(item("筆記")).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await expect.element(menu("筆記裡")).toBeVisible();
    expect(items()).toEqual(["▸第二版", "想法.md"]);
    await userEvent.keyboard("{Enter}");
    await expect.element(menu("第二版裡")).toBeVisible();
    await expect.element(item("草稿.md")).toHaveFocus();
  });
});

/** Opens the menu of 專案 from the keyboard, onto its first item, 讀書會. */
const openByKey = async () => {
  await expect.element(segment()).toBeVisible();
  segment().element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(item("讀書會")).toHaveFocus();
};

describe("going back up", () => {
  test("← goes up a level, onto the folder left, and does nothing at the first", async () => {
    await openVaultOf(FILES, "/n/專案/企劃.md");
    await openByKey();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(item("筆記")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(menu("筆記裡")).toBeVisible();

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(menu("Kushi裡")).toBeVisible();
    await expect.element(item("筆記")).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(menu("專案裡")).toBeVisible();
    await expect.element(item("Kushi")).toHaveFocus();

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(menu("專案裡")).toBeVisible();
    await expect.element(item("Kushi")).toHaveFocus();
    expect(caption()).toEqual(["專案裡"]);
  });

  test("the line at the top does the same, once there is a level to go up to", async () => {
    await openVaultOf(FILES, "/n/專案/企劃.md");
    await userEvent.click(segment());
    await expect.element(menu("專案裡")).toBeVisible();
    expect(document.querySelector("button.folder-menu-caption")).toBeNull();

    await userEvent.click(item("Kushi"));
    await userEvent.click(item("筆記"));
    await userEvent.click(item("筆記裡，退回Kushi"));
    await expect.element(menu("Kushi裡")).toBeVisible();
    await expect.element(item("筆記")).toHaveFocus();
    await userEvent.click(item("Kushi裡，退回專案"));
    await expect.element(menu("專案裡")).toBeVisible();
    await expect.element(item("Kushi")).toHaveFocus();
    expect(document.querySelector("button.folder-menu-caption")).toBeNull();
  });

  test("the arrow keys reach the line at the top, and Enter goes up from it", async () => {
    await openVaultOf(FILES, "/n/專案/企劃.md");
    await openByKey();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("書單.md")).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(item("讀書會裡，退回專案")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(menu("專案裡")).toBeVisible();
    await expect.element(item("讀書會")).toHaveFocus();
  });

  test.each([
    ["the browser's own, with Alt", { altKey: true }],
    ["an IME's, isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["an IME's, keyCode 229", { keyCode: 229 }],
  ])("a ← that is %s, does not", async (_, init) => {
    await openVaultOf(FILES, "/n/專案/企劃.md");
    await userEvent.click(segment());
    await userEvent.click(item("Kushi"));
    await expect.element(item("筆記")).toHaveFocus();
    const event = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      bubbles: true,
      cancelable: true,
      ...init,
    });
    expect(item("筆記").element().dispatchEvent(event)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(caption()).toEqual(["‹Kushi裡"]);
  });

  test("each level is shown from its top, and going up shows the folder left", async () => {
    const many = Array.from({ length: 30 }, (_, index) => `目錄 ${index + 1}`);
    await openVaultOf(
      [
        "專案/a.md",
        ...many.map((name) => `專案/${name}/b.md`),
        ...many.map((name) => `專案/目錄 30/${name}/c.md`),
      ],
      "/n/專案/a.md",
    );
    await userEvent.click(segment());
    await userEvent.click(item("目錄 30"));
    await expect.element(menu("目錄 30裡")).toBeVisible();
    const scroller = () => document.querySelector(".folder-menu:popover-open");
    expect(scroller()?.scrollTop).toBe(0);
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(item("目錄 30")).toHaveFocus();
    const row = item("目錄 30").element().getBoundingClientRect();
    expect(row.bottom).toBeLessThanOrEqual(scroller()?.getBoundingClientRect().bottom ?? 0);
  });
});

describe("an empty folder", () => {
  test("is gone into as any other, says so, and is left from the keyboard", async () => {
    const { vault } = await openVaultOf(FILES, "/n/專案/企劃.md");
    await vault.createFolder(notePath("專案/讀書會/空的"));
    comeBack();
    await openByKey();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("空的")).toHaveFocus();
    expect(document.querySelector(".folder-menu-empty")).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect.element(menu("空的裡")).toBeVisible();
    await expect.element(page.getByText("這裡是空的。")).toBeVisible();
    await expect.element(item("空的裡，退回讀書會")).toHaveFocus();
    await expect.element(item("空的裡，退回讀書會")).toHaveAccessibleDescription("這裡是空的。");
    await userEvent.keyboard("{Enter}");
    await expect.element(item("空的")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(menu("空的裡")).toBeVisible();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(item("空的")).toHaveFocus();
  });
});

describe("the menu, once gone down in", () => {
  /** Has the menu of 專案 show Kushi. */
  const goIntoKushi = async () => {
    await userEvent.click(segment());
    await userEvent.click(item("Kushi"));
    await expect.element(menu("Kushi裡")).toBeVisible();
  };
  const closed = async () => {
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  };

  test("closes on Esc, a click outside or on the folder again, and opens at the first level", async () => {
    await openVaultOf(FILES, "/n/專案/企劃.md");
    await goIntoKushi();
    await userEvent.keyboard("{Escape}");
    await closed();
    await expect.element(segment()).toHaveFocus();

    await goIntoKushi();
    // The menu is over the first lines.
    await mouse.click(innerWidth - 20, innerHeight - 20);
    await closed();

    await goIntoKushi();
    await userEvent.click(segment());
    await closed();

    await userEvent.click(segment());
    await expect.element(menu("專案裡")).toBeVisible();
    expect(items()).toEqual(["▸讀書會", "▸Kushi", "企劃.md"]);
  });

  test("opens a note, the filter folder and the file tree as they were", async () => {
    showFileTreeIn("筆記庫");
    const { router } = await openVaultOf(FILES, "/n/專案/企劃.md");
    const tree = page.getByRole("tree");
    const row = tree.getByRole("treeitem", { name: "Kushi" });
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
    await goIntoKushi();
    await userEvent.click(item("筆記"));
    await expect.element(menu("筆記裡")).toBeVisible();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(menu("Kushi裡")).toBeVisible();
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(page.getByRole("button", { name: "最近修改" }));
    await expect.poll(filterPathShown).toEqual(["全部"]);
    await goIntoKushi();
    expect(filterPathShown()).toEqual(["全部"]);
    await userEvent.click(item("設計.md"));
    await expect.poll(() => addressOf(router)).toBe("/n/專案/Kushi/設計.md");
    await closed();
    expect(filterPathShown()).toEqual(["全部"]);
  });

  test("its last row goes on to the folder gone down to in the file tree", async () => {
    const many = Array.from({ length: 31 }, (_, index) => `專案/Kushi/${index + 1}.md`);
    await openVaultOf(["專案/企劃.md", ...many], "/n/專案/企劃.md");
    await goIntoKushi();
    await userEvent.click(item("還有 1 篇"));
    await closed();
    const row = page.getByRole("treeitem", { name: "Kushi", exact: true });
    await expect.element(row).toHaveFocus();
    await expect.element(row).toHaveAttribute("aria-expanded", "true");
  });
});

describe("the folder gone down to, gone from the vault", () => {
  test("goes up to the nearest level still there, and closes without the first", async () => {
    const { vault } = await openVaultOf(FILES, "/n/專案/企劃.md");
    await openByKey();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(item("筆記")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("第二版")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("草稿.md")).toHaveFocus();

    // Two levels at once.
    vault.deleteOutside("專案/Kushi/筆記/第二版/草稿.md");
    vault.deleteOutside("專案/Kushi/筆記/想法.md");
    comeBack();
    await expect.element(menu("Kushi裡")).toBeVisible();
    expect(items()).toEqual(["設計.md"]);
    await expect.element(item("設計.md")).toHaveFocus();
    // Nor does it go down again by itself once the folder is back.
    vault.writeOutside("專案/Kushi/筆記/第二版/草稿.md", "");
    comeBack();
    await expect.poll(items).toEqual(["▸筆記", "設計.md"]);
    expect(caption()).toEqual(["‹Kushi裡"]);

    for (const file of FILES) {
      if (file !== "專案/Kushi/筆記/想法.md") vault.deleteOutside(file);
    }
    comeBack();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await expect.element(segment()).toHaveFocus();
  });
});
