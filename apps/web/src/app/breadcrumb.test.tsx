// The breadcrumb in the top bar and the menu each of its folders opens
// (AppShell and Menu in docs/design-system.md).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { mouse } from "../editor/view/testing.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  addressOf,
  comeBack,
  filterPathShown,
  openVaultOf,
  renderApp,
  segment,
  showFileTreeIn,
  textsOf,
  unmountApps,
  withHeldReads,
} from "./testing.tsx";

// Other test files leave theirs behind.
beforeEach(() => localStorage.clear());
afterEach(() => {
  unmountApps();
  localStorage.clear();
});

/** The first the last modified. */
const FILES = [
  "專案/Kushi/設計.md",
  "專案/第 1 次.md",
  "專案/白板.canvas",
  "專案/第 10 次.md",
  "專案/第 2 次.md",
  "專案/地圖 10.png",
  "專案/地圖 2.png",
  "專案/讀書會 10/a.md",
  "專案/讀書會 2/a.md",
  "專案/.obsidian/設定.md",
  "專案/.隱藏.md",
  "收件匣.md",
];

const menu = () => page.getByRole("menu");
const item = (name: string) => menu().getByRole("menuitem", { name, exact: true });
const caption = () => textsOf(".folder-menu-caption");
const items = () => textsOf(".folder-menu [role=menuitem]");

/** What the menu of 專案 lists. */
const IN_PROJECTS = [
  "▸讀書會 2",
  "▸讀書會 10",
  "▸Kushi",
  "第 1 次",
  "第 10 次",
  "第 2 次",
  "白板.canvas",
  "地圖 2.png",
  "地圖 10.png",
];

describe("the menu of a folder in the breadcrumb", () => {
  test("lists the folder's folders, notes last modified first, then other files", async () => {
    await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await userEvent.click(segment("專案"));
    await expect.element(menu()).toBeVisible();
    expect(caption()).toEqual(["專案裡"]);
    expect(items()).toEqual(IN_PROJECTS);
  });

  test("a note has its whole file name in its title, another file its extension in the item too", async () => {
    await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await userEvent.click(segment("專案"));
    await expect.element(item("第 1 次")).toHaveAttribute("title", "第 1 次.md");
    await expect.element(item("白板.canvas")).toHaveAttribute("title", "白板.canvas");
  });

  test("a folder and a note of the same name differ, on screen and to a screen reader", async () => {
    await openVaultOf(["專案/收件匣/a.md", "專案/收件匣.md"], "/n/專案/收件匣.md");
    await userEvent.click(segment("專案"));
    await expect.element(menu()).toBeVisible();
    expect(items()).toEqual(["▸收件匣", "收件匣"]);
    const [folder, note] = item("收件匣").elements();
    expect(folder?.getAttribute("aria-haspopup")).toBe("menu");
    expect(note?.hasAttribute("aria-haspopup")).toBe(false);
  });

  test("marks the note open, for a screen reader too", async () => {
    await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await userEvent.click(segment("專案"));
    await expect.element(item("第 2 次")).toHaveAttribute("aria-current", "page");
    expect(textsOf(".folder-menu [aria-current]")).toEqual(["第 2 次"]);
  });

  test("a note chosen opens, the menu closing and the filter folder as it was", async () => {
    const { router } = await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await userEvent.click(segment("專案"));
    await userEvent.click(item("第 10 次"));
    await expect.poll(() => addressOf(router)).toBe("/n/專案/第 10 次.md");
    await expect.element(menu()).not.toBeInTheDocument();
    expect(filterPathShown()).toEqual(["全部"]);
    await userEvent.click(segment("專案"));
    await expect.element(item("第 10 次")).toHaveAttribute("aria-current", "page");
  });

  test("a file that is not a note is off: choosing it does nothing", async () => {
    const { router } = await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await userEvent.click(segment("專案"));
    await expect.element(item("白板.canvas")).toHaveAttribute("aria-disabled", "true");
    // Playwright waits for a disabled button to be enabled.
    await userEvent.click(item("白板.canvas"), { force: true });
    item("白板.canvas").element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(menu()).toBeVisible();
    expect(addressOf(router)).toBe("/n/專案/第 2 次.md");
  });

  test("Esc, a click outside and a second click on the folder close it", async () => {
    await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await userEvent.click(segment("專案"));
    await expect.element(segment("專案")).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");
    await expect.element(menu()).not.toBeInTheDocument();
    await expect.element(segment("專案")).toHaveFocus();
    await expect.element(segment("專案")).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(segment("專案"));
    await expect.element(menu()).toBeVisible();
    // The menu is over the first lines.
    await mouse.click(innerWidth - 20, innerHeight - 20);
    await expect.element(menu()).not.toBeInTheDocument();

    await userEvent.click(segment("專案"));
    await expect.element(menu()).toBeVisible();
    await userEvent.click(segment("專案"));
    await expect.element(menu()).not.toBeInTheDocument();
  });

  test("a click on another folder opens that one's in its place", async () => {
    await openVaultOf(FILES, "/n/專案/Kushi/設計.md");
    await userEvent.click(segment("專案"));
    await expect.poll(caption).toEqual(["專案裡"]);
    await userEvent.click(segment("Kushi"));
    await expect.poll(caption).toEqual(["Kushi裡"]);
    expect(items()).toEqual(["設計"]);
    await expect.element(segment("專案")).toHaveAttribute("aria-expanded", "false");
  });
});

describe("the menu of a folder, from the keyboard", () => {
  test.each([
    ["Enter", "{Enter}"],
    ["Space", " "],
    ["↓", "{ArrowDown}"],
  ])("%s opens it onto its first item, and Esc goes back to the folder", async (_, key) => {
    await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await expect.element(segment("專案")).toBeVisible();
    segment("專案").element().focus();
    await userEvent.keyboard(key);
    await expect.element(item("讀書會 2")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu()).not.toBeInTheDocument();
    await expect.element(segment("專案")).toHaveFocus();
  });

  test("↑ ↓ Home End move between the items, those that are off too, and Enter opens a note", async () => {
    const { router } = await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await expect.element(segment("專案")).toBeVisible();
    segment("專案").element().focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(item("讀書會 2")).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect.element(item("地圖 10.png")).toHaveFocus();
    await userEvent.keyboard("{Home}");
    await expect.element(item("讀書會 2")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}");
    await expect.element(item("第 1 次")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/專案/第 1 次.md");
    await expect.element(menu()).not.toBeInTheDocument();
  });

  test("Tab goes from ☰ to each folder in turn", async () => {
    await openVaultOf(FILES, "/n/專案/Kushi/設計.md");
    await expect.element(segment("專案")).toBeVisible();
    page.getByRole("button", { name: "側欄" }).element().focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(segment("專案")).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(segment("Kushi")).toHaveFocus();
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's keys (%s) do not open it", async (_, composing) => {
    await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await expect.element(segment("專案")).toBeVisible();
    const press = (key: string) =>
      segment("專案")
        .element()
        .dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...composing }),
        );
    press("ArrowDown");
    // Handled, the browser does not make a click of them.
    expect(press("Enter")).toBe(false);
    expect(press(" ")).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(menu().query()).toBeNull();
  });
});

describe("the menu of a folder, the vault listed again while it is open", () => {
  test("follows what is in the folder", async () => {
    const { vault } = await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await userEvent.click(segment("專案"));
    await expect.element(item("第 1 次")).toBeVisible();
    vault.deleteOutside("專案/第 1 次.md");
    vault.writeOutside("專案/新的.md", "", new Date(2026, 11, 10, 21, 59));
    comeBack();
    await expect
      .poll(items)
      .toEqual([...IN_PROJECTS.slice(0, 3), "新的", "第 10 次", ...IN_PROJECTS.slice(5)]);
  });

  test("keeps the focus on an item that moves, and in the menu when the item goes", async () => {
    const { vault } = await openVaultOf(FILES, "/n/專案/第 2 次.md");
    await userEvent.click(segment("專案"));
    await expect.element(item("第 10 次")).toBeVisible();
    item("第 10 次").element().focus();
    vault.writeOutside("專案/第 10 次.md", "", new Date(2026, 11, 10, 21, 59));
    comeBack();
    await expect.poll(() => items()[3]).toBe("第 10 次");
    await expect.element(item("第 10 次")).toHaveFocus();

    vault.deleteOutside("專案/第 10 次.md");
    comeBack();
    await expect.element(item("第 10 次")).not.toBeInTheDocument();
    await expect.element(item("讀書會 2")).toHaveFocus();
  });

  test("closes once the folder is gone, the focus back on the breadcrumb", async () => {
    const { vault } = await openVaultOf(["專案/a.md", "專案/b.md", "收件匣.md"], "/n/專案/a.md");
    await expect.element(segment("專案")).toBeVisible();
    segment("專案").element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("a")).toHaveFocus();
    vault.deleteOutside("專案/a.md");
    vault.deleteOutside("專案/b.md");
    comeBack();
    await expect.element(menu()).not.toBeInTheDocument();
    await expect.element(segment("專案")).toHaveFocus();
    // Nor does it open again.
    await userEvent.keyboard("{Enter}{ArrowDown}");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector(":popover-open")).toBeNull();
  });
});

describe("a folder above the open note renamed or moved in Kushi, the move ending later", () => {
  const row = (name: string) => page.getByRole("treeitem", { name, exact: true });

  /**
   * 專案/Kushi/設計.md open, the sidebar on the file tree, and `start` run
   * with the move it starts held until `finish`.
   */
  const moving = async (start: () => Promise<void>) => {
    showFileTreeIn("筆記庫");
    const held = withHeldReads(
      createMemoryVault({
        name: "筆記庫",
        files: { "專案/Kushi/設計.md": "# 設計\n", "專案/a.md": "", "收件匣.md": "" },
        folders: ["封存"],
      }),
    );
    const source = fakeVaultSource({ start: { _tag: "Ready", vault: held.vault } });
    const { router } = await renderApp("/n/專案/Kushi/設計.md", source);
    await expect.element(row("專案")).toBeVisible();
    await expect.poll(() => document.querySelector(".kushi-line")).not.toBeNull();
    held.hold();
    await start();
    await expect.poll(held.heldReads).toBeGreaterThan(0);
    const finish = async (path: string) => {
      held.releaseReads();
      await expect.poll(() => addressOf(router)).toBe(`/n/${path}`);
      // The file tree has it once the vault is listed again.
      const folder = path.split("/").at(-2) ?? panic("no folder");
      await expect.element(row(folder)).toBeVisible();
    };
    return { finish };
  };

  const rename = (from: string, to: string) => async () => {
    row(from).element().focus();
    await userEvent.keyboard(`{F2}${to}{Enter}`);
  };

  const moveTo = (name: string, to: string) => async () => {
    await userEvent.click(row(name), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
    await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard(`${to}{Enter}`);
  };

  const openByKey = async (name: string) => {
    segment(name).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(menu().getByRole("menuitem").first()).toHaveFocus();
  };

  test.each([
    ["renamed", "專案", rename("專案", "工作"), "工作/Kushi/設計.md", "工作"],
    [
      "with the one above it renamed",
      "Kushi",
      rename("專案", "工作"),
      "工作/Kushi/設計.md",
      "Kushi",
    ],
    ["moved further down", "專案", moveTo("專案", "封存"), "封存/專案/Kushi/設計.md", "專案"],
    ["moved further up", "Kushi", moveTo("Kushi", "/"), "Kushi/設計.md", "Kushi"],
    ["left by the one moved", "專案", moveTo("Kushi", "/"), "Kushi/設計.md", "Kushi"],
  ])(
    "closes the menu of a folder %s, the focus on the breadcrumb",
    async (_, open, start, path, focused) => {
      const { finish } = await moving(start);
      await openByKey(open);
      await finish(path);
      await expect.element(segment(focused)).toHaveFocus();
      await expect.element(menu()).not.toBeInTheDocument();
    },
  );

  test("keeps the focus on the folder's button, its menu closed", async () => {
    const { finish } = await moving(rename("專案", "工作"));
    segment("專案").element().focus();
    await finish("工作/Kushi/設計.md");
    await expect.element(segment("工作")).toHaveFocus();
  });

  test("leaves the focus alone once it has left the breadcrumb", async () => {
    const { finish } = await moving(rename("專案", "工作"));
    await openByKey("專案");
    await userEvent.keyboard("{Escape}");
    await expect.element(segment("專案")).toHaveFocus();
    const search = page.getByRole("button", { name: /^搜尋/ });
    search.element().focus();
    await finish("工作/Kushi/設計.md");
    await expect.element(search).toHaveFocus();
  });
});

describe("the breadcrumb", () => {
  const breadcrumb = () => page.getByRole("navigation", { name: "麵包屑" });

  test("is a path to a screen reader, the note open its current page and not a button", async () => {
    await openVaultOf(FILES, "/n/專案/Kushi/設計.md");
    await expect.element(breadcrumb()).toBeVisible();
    expect(breadcrumb().getByRole("listitem").elements()).toHaveLength(3);
    expect(textsOf(".breadcrumb button")).toEqual(["專案", "Kushi"]);
    expect(textsOf(".breadcrumb [aria-current=page]")).toEqual(["設計"]);
  });

  test("has no button for a note at the root", async () => {
    await openVaultOf(FILES, "/n/收件匣.md");
    await expect.element(breadcrumb()).toHaveTextContent("收件匣");
    expect(textsOf(".breadcrumb button")).toEqual([]);
  });

  test("has only text for a dot folder and what is in it, which are not listed", async () => {
    await openVaultOf([...FILES, "專案/.草稿/子/x.md"], "/n/專案/.草稿/子/x.md");
    await expect.element(breadcrumb()).toHaveTextContent("專案 / .草稿 / 子 / x");
    expect(textsOf(".breadcrumb button")).toEqual(["專案"]);
    expect(breadcrumb().getByRole("listitem").elements()).toHaveLength(4);
  });

  const nameBox = () => breadcrumb().getByRole("listitem").last().element().getBoundingClientRect();

  test("has its folders on the same line as the note's name", async () => {
    await openVaultOf(FILES, "/n/專案/Kushi/設計.md");
    await expect.poll(() => document.querySelector(".kushi-line")).not.toBeNull();
    // Drawn once the one on the page has scrolled away.
    document.querySelector<HTMLElement>(".app-main")?.style.setProperty("min-height", "3000px");
    scrollTo(0, 600);
    await expect.poll(() => nameBox().width).toBeGreaterThan(10);
    const textTop = (selector: string) => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(selector) ?? panic(`no ${selector}`));
      return range.getBoundingClientRect().top;
    };
    expect(textTop(".breadcrumb-folder")).toBeCloseTo(textTop(".breadcrumb-name"), 0);
  });

  test("too long, is cut with …, the whole path in its title; tabbing to a folder cut off shows it", async () => {
    await page.viewport(740, 600);
    const deep = `${Array.from({ length: 12 }, (_, index) => `很深的目錄 ${index + 1}`).join("/")}/筆記.md`;
    await openVaultOf([deep], `/n/${deep}`);
    await expect.element(segment("很深的目錄 1")).toBeVisible();
    const path = document.querySelector(".breadcrumb-path") ?? panic("no path");
    expect(path.scrollWidth).toBeGreaterThan(path.clientWidth);
    expect(getComputedStyle(path).textOverflow).toBe("ellipsis");
    expect(path.getAttribute("title")).toBe(deep);
    // The top bar does not grow with it.
    expect(document.documentElement.scrollWidth).toBe(innerWidth);

    segment("很深的目錄 12").element().focus();
    const box = segment("很深的目錄 12").element().getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(path.getBoundingClientRect().right + 1);
    // Once the focus has left it, it reads from the start again.
    page.getByRole("button", { name: "側欄" }).element().focus();
    expect(path.scrollLeft).toBe(0);
  });

  test("fades out with the top bar while typing, and comes back when tabbed into", async () => {
    await openVaultOf(FILES, "/n/專案/Kushi/設計.md");
    await expect.poll(() => document.querySelector(".kushi-line")).not.toBeNull();
    await userEvent.click(page.getByRole("main").getByText("原本的"));
    await userEvent.keyboard("字");
    const opacity = () =>
      getComputedStyle(document.querySelector(".top-bar") ?? panic("no bar")).opacity;
    await expect.poll(opacity).toBe("0");
    segment("專案").element().focus();
    await expect.poll(opacity).toBe("1");
  });
});
