import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  addressOf,
  filterPathShown,
  openVaultOf,
  renderApp,
  subfolderChip,
  subfolderChips,
  textsOf,
  unmountApps,
} from "./testing.tsx";

// Other test files leave theirs behind.
beforeEach(() => localStorage.clear());
afterEach(() => {
  unmountApps();
  localStorage.clear();
});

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
const list = () => page.getByRole("navigation", { name: "筆記清單" });
/** What the sidebar shows: the path, the folders to go down to, the count and the notes. */
const shown = () => ({
  path: filterPathShown(),
  subfolders: textsOf(".filter-chips-subfolders button"),
  count: textsOf(".note-list-count"),
  notes: textsOf(".note-list-name"),
});

const WHOLE_VAULT = {
  path: ["全部"],
  subfolders: ["圖片", "閱讀", "projects"],
  count: ["5 篇"],
  notes: ["書", "收件匣", "清單", "小說", "總覽"],
};

describe("the filter chips above the note list", () => {
  test("a subfolder goes down to it, a segment of the path back up, the list following", async () => {
    await openVaultOf(FILES);
    await expect.poll(() => shown().notes).toHaveLength(5);
    expect(shown()).toEqual(WHOLE_VAULT);

    await userEvent.click(subfolderChip("projects"));
    await expect.poll(shown).toEqual({
      path: ["全部", "projects"],
      subfolders: ["搬家"],
      count: ["3 篇"],
      notes: ["書", "清單", "總覽"],
    });

    await userEvent.click(subfolderChip("搬家"));
    await userEvent.click(subfolderChip("箱子"));
    await expect.poll(shown).toEqual({
      path: ["全部", "projects", "搬家", "箱子"],
      subfolders: [],
      count: ["1 篇"],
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
    await openVaultOf(FILES);
    await userEvent.click(subfolderChip("圖片"));
    await expect.element(list()).toHaveTextContent("這裡沒有筆記。");
    expect(shown().count).toEqual(["0 篇"]);
    unmountApps();
    // Or the filter folder would be remembered.
    localStorage.clear();

    await openVaultOf(["圖片/地圖.png"]);
    await expect.element(list()).toHaveTextContent("還沒有筆記。");
  });

  test("a row's title is where the note is in the filter folder", async () => {
    await openVaultOf(FILES);
    const book = list().getByRole("link", { name: /^書 / });
    await expect.element(book).toHaveAttribute("title", "projects/搬家/箱子/書");
    await userEvent.click(subfolderChip("projects"));
    await expect.element(book).toHaveAttribute("title", "搬家/箱子/書");
  });

  test("a note opened elsewhere, or the file tree shown and left, keeps the filter folder", async () => {
    const { router } = await openVaultOf(FILES);
    await userEvent.click(subfolderChip("projects"));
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
    await openVaultOf(Array.from({ length: 150 }, (_, index) => `日誌/${index + 1}.md`));
    const body = () => document.querySelector(".sidebar-body");
    await expect.poll(() => shown().notes).toHaveLength(60);
    body()?.scrollTo(0, 100_000);
    await expect.poll(() => shown().notes).toHaveLength(120);
    await userEvent.click(subfolderChip("日誌"));
    await expect.poll(() => shown().count).toEqual(["150 篇"]);
    expect(body()?.scrollTop).toBe(0);
    expect(shown().notes).toHaveLength(60);
  });
});

describe("the filter chips' layout", () => {
  const height = (element: Element | null | undefined) =>
    element?.getBoundingClientRect().height ?? Number.NaN;
  /** Where the text in `element` is drawn. */
  const textBox = (element: Element | null) => {
    const range = document.createRange();
    range.selectNodeContents(element ?? panic("not on screen"));
    return range.getBoundingClientRect();
  };
  const countBox = () => textBox(document.querySelector(".note-list-count"));
  const middle = ({ top, bottom }: DOMRect) => (top + bottom) / 2;

  test("the count is at the end of the path's first line, clear of it, however many lines it takes", async () => {
    await openVaultOf(["工作與專案/二〇二六年春季刊物/印刷與紙張的報價/筆記.md"]);
    for (const name of ["工作與專案", "二〇二六年春季刊物", "印刷與紙張的報價"]) {
      await expect.poll(() => shown().count).toEqual(["1 篇"]);
      const first = textBox(segment("全部").element());
      expect(middle(countBox())).toBeCloseTo(middle(first), 0);
      const sameLine = path()
        .getByRole("button")
        .elements()
        .map(textBox)
        .filter((box) => box.top < first.bottom);
      expect(Math.max(...sameLine.map((box) => box.right))).toBeLessThan(countBox().left);
      // In line with the end of the rows below.
      const row = document.querySelector(".note-list-where")?.getBoundingClientRect();
      expect(countBox().right).toBeCloseTo(row?.right ?? 0, 0);
      await userEvent.click(subfolderChip(name));
    }
    // It wrapped, and its later lines go on under the count.
    const last = segment("印刷與紙張的報價").element();
    expect(textBox(last).top).toBeGreaterThan(countBox().bottom - 1);
  });

  test("the path wraps between names, each › at the end of a line and never at the start of one", async () => {
    const names = ["工作", "客戶專案", "二〇二六年度", "網站改版", "會議紀錄", "第一季", "草稿"];
    await openVaultOf([`${names.join("/")}/筆記.md`]);
    for (const name of names) await userEvent.click(subfolderChip(name));
    await expect.element(segment("草稿")).toBeVisible();
    const items = path().getByRole("listitem").elements();
    const tops = new Set(items.map((item) => Math.round(item.getBoundingClientRect().top)));
    // Like text: more than one to a line.
    expect(tops.size).toBeGreaterThan(1);
    expect(tops.size).toBeLessThan(items.length - 1);
    for (const item of items.slice(0, -1)) {
      // What follows the name in its own item is the ›.
      const name = textBox(item.querySelector("button"));
      const box = item.getBoundingClientRect();
      expect(box.right - name.right).toBeGreaterThan(8);
      expect(height(item)).toBeCloseTo(height(items.at(-1)), 0);
    }
  });

  test("the first note is about 246px down a window 1280 by 820, with more than two rows of subfolders", async () => {
    await page.viewport(1280, 820);
    await openVaultOf(wide(3));
    await expect.element(subfolderChips()).toBeVisible();
    const top = document.querySelector(".note-list-row")?.getBoundingClientRect().top;
    expect(Math.abs((top ?? 0) - 246)).toBeLessThanOrEqual(2);
  });

  test("45 subfolders with long names take no more room than three, each to be reached", async () => {
    await openVaultOf(wide(3));
    await expect.element(subfolderChips()).toBeVisible();
    const three = height(subfolderChips().element());
    unmountApps();
    await openVaultOf(wide(45));
    await expect.element(subfolderChips()).toBeVisible();
    expect(height(subfolderChips().element())).toBeCloseTo(three, 0);
    const buttons = subfolderChips().getByRole("button").elements();
    expect(buttons).toHaveLength(45);
    const whole = (button: Element | undefined) => {
      const row = subfolderChips().element().getBoundingClientRect();
      const chip = button?.getBoundingClientRect();
      return chip !== undefined && chip.top >= row.top - 1 && chip.bottom <= row.bottom + 1;
    };
    subfolderChip("名稱長到自己佔一整行的目錄 1").element().focus();
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(buttons.at(-1));
    await expect.poll(() => whole(buttons.at(-1))).toBe(true);
    await userEvent.keyboard("{Home}");
    await expect.poll(() => whole(buttons[0])).toBe(true);
    // Each can be scrolled to as well.
    for (const button of buttons) {
      button.scrollIntoView({ block: "nearest", behavior: "instant" });
      expect(whole(button)).toBe(true);
    }
  });

  test("both rows start where the text of the group titles does", async () => {
    await openVaultOf(FILES);
    await expect.element(subfolderChip("圖片")).toBeVisible();
    const left = textBox(document.querySelector(".note-list-heading")).left;
    expect(textBox(segment("全部").element()).left).toBeCloseTo(left, 0);
    expect(subfolderChip("圖片").element().getBoundingClientRect().left).toBeCloseTo(left, 0);
  });

  /** Where the subfolders' row is, and each chip in it. */
  const subfolderBoxes = () => {
    const row = subfolderChips().element();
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
    /** How much of a row of chips fades out at `end`, in px. */
    const fade = (end: "start" | "end") =>
      Number.parseFloat(
        getComputedStyle(subfolderChips().element()).getPropertyValue(`--fade-${end}`),
      );
    for (const count of [1, 2]) {
      await openVaultOf(wide(count));
      await expect.element(subfolderChips()).toBeVisible();
      const { row, chips, scrolls } = subfolderBoxes();
      expect(scrolls).toBe(false);
      expect(row.bottom).toBeCloseTo(chips.at(-1)?.bottom ?? 0, 0);
      expect([fade("start"), fade("end")]).toEqual([0, 0]);
      unmountApps();
    }
  });

  test("with more, part of the third row shows, the others scrolled to", async () => {
    await openVaultOf(wide(3));
    await expect.element(subfolderChips()).toBeVisible();
    const { row, chips, scrolls } = subfolderBoxes();
    expect(scrolls).toBe(true);
    expect(chips[1]?.bottom).toBeLessThan(row.bottom);
    const third = chips[2] ?? panic("no third row");
    const seen = (row.bottom - third.top) / third.height;
    expect(seen).toBeGreaterThan(0.5);
    expect(seen).toBeLessThan(0.8);
    expect(subfolderChips().element().scrollWidth).toBe(subfolderChips().element().clientWidth);
  });

  test("a chip moved to from the keyboard is whole, there and back", async () => {
    await openVaultOf(wide(6));
    await expect.element(subfolderChips()).toBeVisible();
    const buttons = Array.from(subfolderChips().element().querySelectorAll("button"));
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
    await openVaultOf([`工作/客戶專案/二〇二六年度/網站改版/會議紀錄/${long}/筆記.md`]);
    for (const name of ["工作", "客戶專案", "二〇二六年度", "網站改版", "會議紀錄", long]) {
      await userEvent.click(subfolderChip(name));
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
    await openVaultOf(FILES);
    await expect.element(subfolderChip("projects")).toBeVisible();
    page.getByRole("button", { name: /^搜尋/ }).element().focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(page.getByRole("link", { name: "任務" })).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(segment("全部")).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(subfolderChip("圖片")).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(subfolderChip("圖片")).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(subfolderChip("閱讀")).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(list().getByRole("link", { name: /^書 / })).toHaveFocus();
    // Back to the chip it was left on.
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(subfolderChip("閱讀")).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}{Enter}");
    await expect.element(segment("projects")).toHaveFocus();
    await userEvent.keyboard("{Tab} ");
    await expect.element(segment("搬家")).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{Enter}");
    await expect.element(segment("全部")).toHaveFocus();
    expect(shown().path).toEqual(["全部"]);
  });

  test("a click leaves the focus on the path's last segment too", async () => {
    await openVaultOf(FILES);
    await userEvent.click(subfolderChip("projects"));
    await expect.element(segment("projects")).toHaveFocus();
  });

  describe("when a folder went away outside Kushi", () => {
    /** 搬家 is deleted outside, and the person comes back to Kushi. */
    const deleteOutside = (vault: MemoryVault) => {
      vault.deleteOutside("projects/搬家/箱子/書.md");
      vault.deleteOutside("projects/搬家/清單.md");
      window.dispatchEvent(new FocusEvent("focus"));
    };

    test("the focus goes from its chip, to go down to it, to the path's last segment", async () => {
      const { vault } = await openVaultOf(FILES);
      await userEvent.click(subfolderChip("projects"));
      await userEvent.keyboard("{Tab}");
      await expect.element(subfolderChip("搬家")).toHaveFocus();
      deleteOutside(vault);
      await expect.poll(() => shown().subfolders).toEqual([]);
      await expect.element(segment("projects")).toHaveFocus();
    });

    test("the focus goes from its segment of the path to the last one left", async () => {
      const { vault } = await openVaultOf(FILES);
      await userEvent.click(subfolderChip("projects"));
      await userEvent.click(subfolderChip("搬家"));
      await expect.element(segment("搬家")).toHaveFocus();
      deleteOutside(vault);
      await expect.poll(() => shown().path).toEqual(["全部", "projects"]);
      await expect.element(segment("projects")).toHaveFocus();
    });

    test("the focus stays on a chip that is still there", async () => {
      const { vault } = await openVaultOf(FILES);
      await userEvent.click(subfolderChip("projects"));
      await userEvent.keyboard("{ArrowLeft}");
      await expect.element(segment("全部")).toHaveFocus();
      deleteOutside(vault);
      await expect.poll(() => shown().subfolders).toEqual([]);
      await expect.element(segment("全部")).toHaveFocus();
    });

    test("the focus stays in the editor when it is there", async () => {
      const { vault } = await openVaultOf(FILES, "/n/閱讀/小說.md");
      await userEvent.click(subfolderChip("projects"));
      await userEvent.click(subfolderChip("搬家"));
      const editor = () => document.querySelector<HTMLElement>(".kushi-editor-text");
      await expect.poll(editor).not.toBeNull();
      editor()?.focus();
      expect(document.activeElement).toBe(editor());
      deleteOutside(vault);
      await expect.poll(() => shown().path).toEqual(["全部", "projects"]);
      expect(document.activeElement).toBe(editor());
    });

    test("the focus stays nowhere when it had left the chip", async () => {
      const { vault } = await openVaultOf(FILES);
      await userEvent.click(subfolderChip("projects"));
      await userEvent.click(subfolderChip("搬家"));
      await expect.element(segment("搬家")).toHaveFocus();
      segment("搬家").element().blur();
      deleteOutside(vault);
      await expect.poll(() => shown().path).toEqual(["全部", "projects"]);
      expect(document.activeElement).toBe(document.body);
    });
  });
});

describe("the filter chips to a screen reader", () => {
  test("the path is a list with its last segment the current location; the subfolders are a list", async () => {
    await openVaultOf(FILES);
    await userEvent.click(subfolderChip("projects"));
    await expect.element(segment("projects")).toHaveAttribute("aria-current", "location");
    await expect.element(segment("全部")).not.toHaveAttribute("aria-current");
    expect(path().getByRole("listitem").elements()).toHaveLength(2);
    await expect.element(page.getByRole("list", { name: "往下一層" })).toBeVisible();
    // Its name is only said.
    expect(page.getByText("往下一層").query()).toBeNull();
    expect(subfolderChips().getByRole("listitem").elements()).toHaveLength(1);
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
    expect(shown()).toMatchObject({ path: ["全部"], count: [] });
    gate.resolve();
    await expect.poll(() => shown().count).toEqual(["1 篇"]);
  });
});
