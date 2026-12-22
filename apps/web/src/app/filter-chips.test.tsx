import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

/** Opens a vault of these files at `path`, the first the last modified, all of them today. */
const open = (files: readonly string[], path = "/") => {
  const clock = createManualClock(new Date(2026, 11, 10, 22, 0));
  const vault = createMemoryVault({ name: "筆記庫", files: {} }, () => clock.now().getTime());
  for (const [index, file] of files.entries()) {
    vault.writeOutside(file, "原本的\n", new Date(2026, 11, 10, 21, -index));
  }
  return renderApp(path, fakeVaultSource({ start: { _tag: "Ready", vault } }), { clock });
};

const FILES = [
  "projects/搬家/箱子/書.md",
  "收件匣.md",
  "projects/搬家/清單.md",
  "閱讀/小說.md",
  "projects/總覽.md",
  "圖片/地圖.png",
  ".obsidian/設定.md",
];

const path = () => page.getByRole("navigation", { name: "目前所在" });
const segment = (name: string) => path().getByRole("button", { name, exact: true });
const subfolders = () => page.getByRole("list", { name: /^(第一層|往下一層)$/ });
const subfolder = (name: string) => subfolders().getByRole("button", { name, exact: true });
const list = () => page.getByRole("navigation", { name: "筆記清單" });
const texts = (selector: string) =>
  Array.from(document.querySelectorAll(selector), (element) => element.textContent);
/** What the sidebar shows: the path, the folders to go down to under their caption, the count and the notes. */
const shown = () => ({
  path: texts('nav[aria-label="目前所在"] button'),
  caption: texts(".filter-chips-caption"),
  subfolders: texts(".filter-chips-subfolders button"),
  count: texts(".note-list-count > *"),
  notes: texts(".note-list-name"),
});

const WHOLE_VAULT = {
  path: ["全部"],
  caption: ["第一層"],
  subfolders: ["圖片", "閱讀", "projects"],
  count: ["整個筆記庫", "5 篇"],
  notes: ["書", "收件匣", "清單", "小說", "總覽"],
};

describe("the filter chips above the note list", () => {
  test("a subfolder goes down to it, a segment of the path back up, the list following", async () => {
    await open(FILES);
    await expect.poll(() => shown().notes).toHaveLength(5);
    expect(shown()).toEqual(WHOLE_VAULT);

    await userEvent.click(subfolder("projects"));
    await expect.poll(shown).toEqual({
      path: ["全部", "projects"],
      caption: ["往下一層"],
      subfolders: ["搬家"],
      count: ["含子目錄", "3 篇"],
      notes: ["書", "清單", "總覽"],
    });

    await userEvent.click(subfolder("搬家"));
    await userEvent.click(subfolder("箱子"));
    await expect.poll(shown).toEqual({
      path: ["全部", "projects", "搬家", "箱子"],
      caption: [],
      subfolders: [],
      count: ["含子目錄", "1 篇"],
      notes: ["書"],
    });

    await userEvent.click(segment("projects"));
    await expect.poll(() => shown().path).toEqual(["全部", "projects"]);
    expect(shown().notes).toEqual(["書", "清單", "總覽"]);
    await userEvent.click(segment("全部"));
    await expect.poll(() => shown().count).toEqual(WHOLE_VAULT.count);
    expect(shown().notes).toEqual(WHOLE_VAULT.notes);
  });

  test("a folder with no notes under it says so, a vault with none that it has none yet", async () => {
    await open(FILES);
    await userEvent.click(subfolder("圖片"));
    await expect.element(list()).toHaveTextContent("這裡沒有筆記。");
    expect(shown().count).toEqual(["含子目錄", "0 篇"]);
    unmountApps();
    // Or the filter folder would be remembered.
    localStorage.clear();

    await open(["圖片/地圖.png"]);
    await expect.element(list()).toHaveTextContent("還沒有筆記。");
  });

  test("a row's title is where the note is in the filter folder", async () => {
    await open(FILES);
    const book = list().getByRole("link", { name: /^書 / });
    await expect.element(book).toHaveAttribute("title", "projects/搬家/箱子/書");
    await userEvent.click(subfolder("projects"));
    await expect.element(book).toHaveAttribute("title", "搬家/箱子/書");
  });

  test("a note opened elsewhere, or the file tree shown and left, keeps the filter folder", async () => {
    const { router } = await open(FILES);
    await userEvent.click(subfolder("projects"));
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(page.getByRole("combobox", { name: "筆記名稱" })).toHaveFocus();
    await userEvent.keyboard("小說{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/閱讀/小說.md");
    expect(shown().path).toEqual(["全部", "projects"]);
    expect(shown().notes).toEqual(["書", "清單", "總覽"]);

    await userEvent.click(page.getByRole("button", { name: "瀏覽目錄…" }));
    await expect.element(page.getByRole("tree", { name: "目錄樹" })).toBeVisible();
    await expect.element(path()).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "最近修改" }));
    await expect.poll(() => shown().path).toEqual(["全部", "projects"]);
    expect(shown().notes).toEqual(["書", "清單", "總覽"]);
  });

  test("the list starts at the top again, with its first batch, in another filter folder", async () => {
    await open(Array.from({ length: 150 }, (_, index) => `日誌/${index + 1}.md`));
    const body = () => document.querySelector(".sidebar-body");
    await expect.poll(() => shown().notes).toHaveLength(60);
    body()?.scrollTo(0, 100_000);
    await expect.poll(() => shown().notes).toHaveLength(120);
    await userEvent.click(subfolder("日誌"));
    await expect.poll(() => shown().count).toEqual(["含子目錄", "150 篇"]);
    expect(body()?.scrollTop).toBe(0);
    expect(shown().notes).toHaveLength(60);
  });
});

describe("the filter chips' layout", () => {
  const height = (element: Element | null | undefined) =>
    element?.getBoundingClientRect().height ?? Number.NaN;

  test("both rows start where the text of the caption, the count and the group titles does", async () => {
    await open(FILES);
    await expect.element(subfolder("圖片")).toBeVisible();
    const textLeft = (selector: string) => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(selector) ?? panic(`no ${selector}`));
      return range.getBoundingClientRect().left;
    };
    const left = textLeft(".filter-chips-caption");
    expect(textLeft(".note-list-count")).toBeCloseTo(left, 0);
    expect(textLeft(".note-list-heading")).toBeCloseTo(left, 0);
    expect(segment("全部").element().getBoundingClientRect().left).toBeCloseTo(left, 0);
    expect(subfolder("圖片").element().getBoundingClientRect().left).toBeCloseTo(left, 0);
  });

  /** Where the subfolders' row is, and each chip in it. */
  const subfolderBoxes = () => {
    const row = subfolders().element();
    return {
      row: row.getBoundingClientRect(),
      chips: Array.from(row.querySelectorAll("button"), (chip) => chip.getBoundingClientRect()),
      scrolls: row.scrollHeight > row.clientHeight,
    };
  };
  /** Folders whose names take a row each. */
  const wide = (count: number) =>
    Array.from({ length: count }, (_, index) => `名稱長到自己佔一整行的目錄 ${index + 1}/筆記.md`);

  test("one or two rows of subfolders are all there is, with no room left below", async () => {
    for (const count of [1, 2]) {
      await open(wide(count));
      await expect.element(subfolders()).toBeVisible();
      const { row, chips, scrolls } = subfolderBoxes();
      expect(scrolls).toBe(false);
      expect(row.bottom).toBeCloseTo(chips.at(-1)?.bottom ?? 0, 0);
      unmountApps();
    }
  });

  test("with more, part of the third row shows, the others scrolled to", async () => {
    await open(wide(3));
    await expect.element(subfolders()).toBeVisible();
    const { row, chips, scrolls } = subfolderBoxes();
    expect(scrolls).toBe(true);
    expect(chips[1]?.bottom).toBeLessThan(row.bottom);
    const third = chips[2] ?? panic("no third row");
    const seen = (row.bottom - third.top) / third.height;
    expect(seen).toBeGreaterThan(0.5);
    expect(seen).toBeLessThan(0.8);
    expect(subfolders().element().scrollWidth).toBe(subfolders().element().clientWidth);
  });

  test("a chip moved to from the keyboard is whole, there and back", async () => {
    await open(wide(6));
    await expect.element(subfolders()).toBeVisible();
    const buttons = Array.from(subfolders().element().querySelectorAll("button"));
    buttons[0]?.focus();
    const there = buttons.slice(1).map((button) => ["{ArrowRight}", button] as const);
    const back = buttons.slice(0, -1).toReversed();
    const steps = [...there, ...back.map((button) => ["{ArrowLeft}", button] as const)];
    for (const [key, button] of steps) {
      await userEvent.keyboard(key);
      expect(document.activeElement).toBe(button);
      await expect
        .poll(() => {
          const { row } = subfolderBoxes();
          const chip = button.getBoundingClientRect();
          return chip.top >= row.top - 1 && chip.bottom <= row.bottom + 1;
        })
        .toBe(true);
    }
  });

  test("a deep path wraps, its last segment whole however long its name", async () => {
    const long = "一個名稱很長很長的目錄用來確認最後一段不會被截掉也不會超出側欄";
    await open([`工作/客戶專案/二〇二六年度/網站改版/會議紀錄/${long}/筆記.md`]);
    for (const name of ["工作", "客戶專案", "二〇二六年度", "網站改版", "會議紀錄", long]) {
      await userEvent.click(subfolder(name));
    }
    await expect.element(segment(long)).toBeInViewport({ ratio: 1 });
    const last = segment(long).element();
    expect(last.scrollWidth).toBe(last.clientWidth);
    expect(height(last)).toBeGreaterThan(height(segment("工作").element()) * 1.5);
    const sidebar = page.getByRole("complementary").element().getBoundingClientRect();
    expect(last.getBoundingClientRect().right).toBeLessThan(sidebar.right);
    expect(segment("會議紀錄").element().getBoundingClientRect().top).toBeGreaterThan(
      segment("工作").element().getBoundingClientRect().top,
    );
  });
});

describe("the filter chips from the keyboard", () => {
  test("each row is one Tab stop, moved in with ← →; Enter or Space goes to the path's last segment", async () => {
    await open(FILES);
    await expect.element(subfolder("projects")).toBeVisible();
    page.getByRole("button", { name: /^搜尋/ }).element().focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(segment("全部")).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(subfolder("圖片")).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(subfolder("圖片")).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(subfolder("閱讀")).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(list().getByRole("link", { name: /^書 / })).toHaveFocus();
    // Back to the chip it was left on.
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(subfolder("閱讀")).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}{Enter}");
    await expect.element(segment("projects")).toHaveFocus();
    await userEvent.keyboard("{Tab} ");
    await expect.element(segment("搬家")).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{Enter}");
    await expect.element(segment("全部")).toHaveFocus();
    expect(shown().path).toEqual(["全部"]);
  });

  test("a click leaves the focus on the path's last segment too", async () => {
    await open(FILES);
    await userEvent.click(subfolder("projects"));
    await expect.element(segment("projects")).toHaveFocus();
  });
});

describe("the filter chips to a screen reader", () => {
  test("the path is a list with its last segment the current location; the subfolders are a list", async () => {
    await open(FILES);
    await userEvent.click(subfolder("projects"));
    await expect.element(segment("projects")).toHaveAttribute("aria-current", "location");
    await expect.element(segment("全部")).not.toHaveAttribute("aria-current");
    expect(path().getByRole("listitem").elements()).toHaveLength(2);
    await expect.element(page.getByRole("list", { name: "往下一層" })).toBeVisible();
    expect(subfolders().getByRole("listitem").elements()).toHaveLength(1);
  });

  test("until the vault is listed there is no count and nothing to go down to", async () => {
    const vault = createMemoryVault({ name: "筆記庫", files: { "projects/總覽.md": "" } });
    const gate = Promise.withResolvers<void>();
    const held = {
      ...vault,
      listTree: async () => {
        await gate.promise;
        return vault.listTree();
      },
    };
    await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault: held } }));
    await expect.element(list()).toHaveTextContent("正在列出筆記…");
    expect(shown()).toMatchObject({ path: ["全部"], caption: [], count: [] });
    gate.resolve();
    await expect.poll(() => shown().count).toEqual(["整個筆記庫", "1 篇"]);
  });
});
