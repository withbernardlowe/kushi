import { afterEach, beforeEach, describe, expect, onTestFinished, test } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { inChromium, mouse } from "../editor/view/testing.ts";
import {
  addressOf,
  emulateTouchScreen,
  filterPathShown,
  openCommandPalette,
  openVaultOf,
  showOnComputer,
  showOnPhone,
  subfolderChip,
  subfolderChips,
  textsOf,
  unmountApps,
} from "./testing.tsx";

beforeEach(() => showOnPhone());
afterEach(unmountApps);

const list = () => page.getByRole("navigation", { name: "筆記清單" });
const row = (name: string) => list().getByRole("link", { name: new RegExp(`^${name} `) });
const back = () => page.getByRole("button", { name: "回到清單" });
const newNote = () => page.getByRole("button", { name: "新增筆記", exact: true });
const noteName = (name: string) => page.getByRole("heading", { level: 1, name });
const vaultMenu = () => page.getByRole("button", { name: "筆記庫", exact: true });
const editor = () => document.querySelector(".kushi-editor") ?? panic("no editor");
const listScroller = () =>
  document.querySelector('nav[aria-label="筆記清單"]')?.parentElement ?? panic("no list");
const boxOf = (target: { element: () => Element }) => target.element().getBoundingClientRect();
const indexIn = ({ history }: Awaited<ReturnType<typeof openVaultOf>>["router"]) =>
  // oxlint-disable-next-line eslint/no-underscore-dangle -- the name is the router's.
  history.location.state.__TSR_index;

const FILES = ["想法.md", "projects/搬家/打包清單.md", "projects/總覽.md", "閱讀/小說.md"];
/** Enough notes for several batches of rows. */
const MANY = Array.from({ length: 200 }, (_, index) => `筆記${index + 1}號.md`);

/** Scrolls the list to its end, again and again, until the row `name` is listed; then to that row. */
const scrollTo = async (name: string) => {
  await expect
    .poll(() => {
      listScroller().scrollTop = listScroller().scrollHeight;
      return row(name).query();
    })
    .not.toBeNull();
  row(name).element().scrollIntoView({ block: "center" });
};

describe("the list page", () => {
  test("is what / shows: the notes across the screen, under the vault's name, with no sidebar", async () => {
    await openVaultOf(FILES);
    await expect.element(row("想法")).toBeVisible();
    expect(page.getByText("從左邊選一篇筆記。").query()).toBeNull();
    await expect.element(vaultMenu()).toBeVisible();
    await expect.element(page.getByRole("button", { name: "搜尋" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "全部", exact: true })).toBeVisible();
    await expect.element(page.getByText("4 篇")).toBeVisible();
    expect(page.getByRole("button", { name: "側欄" }).query()).toBeNull();
    expect(page.getByRole("complementary").query()).toBeNull();
    expect(boxOf(row("想法"))).toMatchObject({ left: 0, right: 390 });
  });

  test("shows the note list even where the computer's sidebar has the file tree", async () => {
    localStorage.setItem("kushi-sidebar-view:筆記庫", "folders");
    localStorage.setItem("kushi-sidebar", "closed");
    await openVaultOf(FILES);
    await expect.element(row("想法")).toBeVisible();
  });

  test("both rows of filter chips scroll sideways on their own, the page does not", async () => {
    const folders = Array.from({ length: 12 }, (_, index) => `很長的目錄名稱/第${index}個子目錄`);
    await openVaultOf(folders.map((folder) => `${folder}/筆記.md`));
    await userEvent.click(subfolderChip("很長的目錄名稱"));
    const chips = subfolderChips().element();
    expect(chips.scrollWidth).toBeGreaterThan(chips.clientWidth);
    expect(
      new Set(Array.from(chips.children, (chip) => boxOf({ element: () => chip }).top)).size,
    ).toBe(1);
    await userEvent.click(subfolderChip("第11個子目錄"));
    expect(filterPathShown()).toEqual(["全部", "很長的目錄名稱", "第11個子目錄"]);
    expect(document.documentElement.scrollWidth).toBe(390);
  });

  test("a filter folder deep down is in view on the path as the app opens", async () => {
    const deep = "第一層的目錄名稱/第二層的目錄名稱/第三層的目錄名稱/第四層的目錄名稱";
    localStorage.setItem("kushi-filter-folder:筆記庫", deep);
    await openVaultOf([`${deep}/筆記.md`]);
    const chip = () => page.getByRole("button", { name: "第四層的目錄名稱", exact: true });
    await expect.element(chip()).toBeVisible();
    const { left, right } = boxOf(chip());
    const count = boxOf(page.getByText("1 篇"));
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(count.left);
    // The count stays at the end as the path is scrolled back to its start.
    const all = page.getByRole("button", { name: "全部", exact: true });
    expect(boxOf(all).right).toBeLessThan(0);
    all.element().scrollIntoView({ behavior: "instant" });
    expect(boxOf(all).left).toBeGreaterThanOrEqual(0);
    expect(boxOf(page.getByText("1 篇"))).toEqual(count);
    expect(count.right).toBeLessThanOrEqual(390);
  });

  test("＋ makes a note in the filter folder and opens it, its name to be typed", async () => {
    const { vault, router } = await openVaultOf(FILES);
    await userEvent.click(subfolderChip("projects"));
    await userEvent.click(newNote());
    await expect.poll(() => addressOf(router)).toBe("/n/projects/未命名.md");
    expect(vault.textOf("projects/未命名.md")).toBe("");
    await expect.element(page.getByRole("textbox", { name: "筆記名稱" })).toHaveFocus();
    await userEvent.click(back());
    await expect.element(row("未命名")).toBeVisible();
    expect(filterPathShown()).toEqual(["全部", "projects"]);
  });

  test("the last note can be scrolled clear of ＋", async () => {
    await openVaultOf(MANY.slice(0, 30));
    await scrollTo("筆記30號");
    listScroller().scrollTop = listScroller().scrollHeight;
    expect(boxOf(row("筆記30號")).bottom).toBeLessThanOrEqual(boxOf(newNote()).top);
  });
});

describe("the note page", () => {
  test("a note picked opens across the whole screen, with ‹, its folder and ⋯ above it", async () => {
    const { router } = await openVaultOf(FILES);
    await userEvent.click(row("打包清單"));
    await expect.element(noteName("打包清單")).toBeVisible();
    expect(addressOf(router)).toBe("/n/projects/搬家/打包清單.md");
    await expect.element(back()).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "打開搬家的選單" }))
      .toHaveTextContent("projects / 搬家");
    await expect.element(page.getByRole("button", { name: "這篇筆記的選單" })).toBeVisible();
    expect(list().query()).toBeNull();
    expect(newNote().query()).toBeNull();
    expect(boxOf(page.getByRole("main"))).toMatchObject({ left: 0, right: 390 });
  });

  test("the folder opens what is in it; a note at the root says the vault's name", async () => {
    const { router } = await openVaultOf(
      [...FILES, "projects/搬家/估價比較.md"],
      "/n/projects/搬家/打包清單.md",
    );
    await userEvent.click(page.getByRole("button", { name: "打開搬家的選單" }));
    await userEvent.click(page.getByRole("menuitem", { name: "估價比較" }));
    await expect.poll(() => addressOf(router)).toBe("/n/projects/搬家/估價比較.md");
    await router.navigate({ to: "/n/$", params: { _splat: "想法.md" } });
    await expect.element(noteName("想法")).toBeVisible();
    await expect.element(page.getByRole("banner").getByText("筆記庫")).toBeVisible();
  });

  test("a note that is not there says so in a heading, with a way back", async () => {
    const { router } = await openVaultOf(FILES, "/n/沒有.md");
    await expect.element(page.getByRole("heading", { level: 1, name: "找不到筆記" })).toHaveFocus();
    await userEvent.click(back());
    await expect.poll(() => addressOf(router)).toBe("/");
  });
});

describe("‹ and the system's back", () => {
  test("‹ goes back to the list where it was, however many batches down", async () => {
    await openVaultOf(MANY);
    await scrollTo("筆記170號");
    const { scrollTop } = listScroller();
    const { top } = boxOf(row("筆記170號"));
    await userEvent.click(row("筆記170號"));
    await expect.element(noteName("筆記170號")).toBeVisible();
    await userEvent.click(back());
    await expect.element(row("筆記170號")).toBeVisible();
    expect(listScroller().scrollTop).toBe(scrollTop);
    expect(boxOf(row("筆記170號")).top).toBe(top);
    await expect.element(row("筆記170號")).toHaveFocus();
  });

  /**
   * Opens 甲.md from the list, then 乙.md from a link: the one in the folder's
   * menu, as links in the text do not open notes yet.
   */
  const followLink = async () => {
    const { router } = await openVaultOf(["日記/甲.md", "日記/乙.md"]);
    await userEvent.click(row("甲"));
    await expect.element(noteName("甲")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "打開日記的選單" }));
    await userEvent.click(page.getByRole("menuitem", { name: "乙" }));
    await expect.element(noteName("乙")).toBeVisible();
    return router;
  };

  test("back goes a step at a time: from a note to the one it was opened from, then to the list", async () => {
    const router = await followLink();
    router.history.back();
    await expect.element(noteName("甲")).toBeVisible();
    router.history.back();
    await expect.element(row("甲")).toBeVisible();
    expect(addressOf(router)).toBe("/");
  });

  test("‹ goes straight to the list from there, and the history does not grow", async () => {
    const router = await followLink();
    expect(indexIn(router)).toBe(2);
    for (let time = 0; time < 3; time += 1) {
      await userEvent.click(back());
      await expect.poll(() => addressOf(router)).toBe("/");
      expect(indexIn(router)).toBe(0);
      await userEvent.click(row("乙"));
      await expect.element(noteName("乙")).toBeVisible();
      expect(indexIn(router)).toBe(1);
    }
  });

  test("‹ on a note opened from its address puts the list in its place", async () => {
    const { router } = await openVaultOf(FILES, "/n/想法.md");
    await expect.element(noteName("想法")).toBeVisible();
    await userEvent.click(back());
    await expect.element(row("想法")).toBeVisible();
    expect(indexIn(router)).toBe(0);
  });

  test("‹ after ⋯ was opened and closed goes to the list, not past it", async () => {
    const { router } = await openVaultOf(FILES, "/n/閱讀/小說.md");
    await userEvent.click(back());
    await userEvent.click(row("想法"));
    await userEvent.click(page.getByRole("button", { name: "這篇筆記的選單" }));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(back());
    await expect.poll(() => addressOf(router)).toBe("/");
  });

  test("back from a note being typed in, the next one has its top bar", async () => {
    const { router } = await openVaultOf(["甲.md", "乙.md"]);
    await userEvent.click(row("甲"));
    await userEvent.click(page.getByRole("main").getByText("原本的"));
    await userEvent.keyboard("改");
    const topBar = page.getByRole("banner");
    await expect.element(topBar).toHaveAttribute("data-immersed", "true");
    router.history.back();
    await expect.element(row("乙")).toBeVisible();
    await expect.element(topBar).toHaveAttribute("data-immersed", "false");
  });

  test("back from the vault list, 切換筆記庫…, is the vault open before", async () => {
    const { vault, router } = await openVaultOf(FILES);
    await userEvent.click(vaultMenu());
    await userEvent.click(page.getByRole("menuitem", { name: "切換筆記庫…" }));
    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
    vault.writeOutside("新的.md", "");
    router.history.back();
    await expect.element(row("想法")).toBeVisible();
    await expect.element(row("新的")).toBeVisible();
    expect(addressOf(router)).toBe("/");
    expect(indexIn(router)).toBe(0);
    await userEvent.click(row("想法"));
    await expect.element(noteName("想法")).toBeVisible();
  });

  test("a note picked in the search from the list comes right after the list", async () => {
    const { router } = await openVaultOf(FILES);
    await userEvent.click(page.getByRole("button", { name: "搜尋" }));
    await userEvent.keyboard("小說{Enter}");
    await expect.element(noteName("小說")).toBeVisible();
    router.history.back();
    await expect.element(row("小說")).toBeVisible();
  });
});

describe("the focus on a new page", () => {
  test("is on the note's name without opening the keyboard, and back on the row it came from", async () => {
    await openVaultOf(FILES);
    await userEvent.click(row("想法"));
    await expect.element(noteName("想法")).toHaveFocus();
    await userEvent.click(back());
    await expect.element(row("想法")).toHaveFocus();
  });

  test("goes to the next note's name from the top bar, and on back too", async () => {
    const { router } = await openVaultOf(["日記/甲.md", "日記/乙.md"], "/n/日記/甲.md");
    await userEvent.click(page.getByRole("button", { name: "打開日記的選單" }));
    await userEvent.click(page.getByRole("menuitem", { name: "乙" }));
    await expect.element(noteName("乙")).toHaveFocus();
    page.getByRole("button", { name: "這篇筆記的選單" }).element().focus();
    router.history.back();
    await expect.element(noteName("甲")).toHaveFocus();
  });

  test("is on the list's heading when the note's row is not in view", async () => {
    const { router } = await openVaultOf(MANY, "/n/筆記170號.md");
    await expect.element(noteName("筆記170號")).toBeVisible();
    await userEvent.click(back());
    await expect.poll(() => addressOf(router)).toBe("/");
    await expect.element(page.getByRole("heading", { level: 1, name: "筆記清單" })).toHaveFocus();
    expect(listScroller().scrollTop).toBe(0);
  });
});

describe("the vault menu's end has 深色 and 版本, not the corner", () => {
  test("深色 switches the theme and says whether it is on", async () => {
    await openVaultOf(FILES);
    expect(
      getComputedStyle(document.querySelector(".page-corner") ?? panic("no corner")).display,
    ).toBe("none");
    const dark = () => document.documentElement.dataset["theme"] === "dark";
    expect(dark()).toBe(false);
    await userEvent.click(vaultMenu());
    expect(textsOf(".vault-menu [role=menuitem], dialog[open] [role=menuitem]")).toEqual([
      "切換筆記庫…",
      "標記問題…",
      "深色 關",
      expect.stringMatching(/^版本/),
    ]);
    await userEvent.click(page.getByRole("menuitem", { name: "深色 關" }));
    expect(dark()).toBe(true);
    await userEvent.click(vaultMenu());
    await userEvent.click(page.getByRole("menuitem", { name: "深色 開" }));
    expect(dark()).toBe(false);
  });

  test("版本 opens the version's details, which back closes", async () => {
    const { router } = await openVaultOf(FILES);
    await userEvent.click(vaultMenu());
    await userEvent.click(page.getByRole("menuitem", { name: /^版本/ }));
    const details = page.getByRole("dialog", { name: "版本" });
    await expect.element(details.getByText(/^目前版本/)).toBeVisible();
    router.history.back();
    await expect.element(details).not.toBeInTheDocument();
    await expect.element(vaultMenu()).toHaveFocus();
  });
});

describe("notices", () => {
  test("keep clear of ＋", async () => {
    const { vault } = await openVaultOf(FILES, "/n/想法.md");
    await expect.element(noteName("想法")).toBeVisible();
    await userEvent.click(page.getByRole("main").getByText("原本的"));
    await userEvent.keyboard("改");
    vault.deleteOutside("想法.md");
    window.dispatchEvent(new Event("focus"));
    const notice = () => page.getByRole("status", { name: "通知" }).getByText(/已經不在原來的位置/);
    await expect.element(notice()).toBeVisible();
    // The top bar faded as the note was typed in; it is back.
    await mouse.move(100, 500);
    await userEvent.click(back());
    await expect.element(newNote()).toBeVisible();
    const shown = document.querySelector(".notice") ?? panic("no notice");
    expect(shown.getBoundingClientRect().bottom).toBeLessThanOrEqual(boxOf(newNote()).top);
  });
});

describe("what a finger needs", () => {
  /** What can be tapped on screen now and is smaller than 44px, by its text. */
  const tooSmall = () =>
    Array.from(document.querySelectorAll("button, a[href], [role=menuitem], input")).flatMap(
      (each) => {
        if (!each.checkVisibility({ visibilityProperty: true })) return [];
        const { width, height } = each.getBoundingClientRect();
        return width >= 44 && height >= 44
          ? []
          : [`${each.ariaLabel ?? each.textContent} ${width}×${height}`];
      },
    );

  test.runIf(inChromium).each([390, 320])(
    "at %ipx everything is at least 44px, and no page scrolls sideways",
    async (width) => {
      await showOnPhone(width, 640);
      await emulateTouchScreen();
      await openVaultOf([...FILES, "一/二.md", "很長很長的目錄名稱/再一個很長的目錄名稱/筆記.md"]);
      await expect.element(subfolderChip("一")).toBeVisible();
      expect(tooSmall()).toEqual([]);
      await userEvent.click(subfolderChip("一"));
      await expect.element(row("二")).toBeVisible();
      expect(tooSmall()).toEqual([]);
      await userEvent.click(page.getByRole("button", { name: "全部", exact: true }));
      await userEvent.click(subfolderChip("projects"));
      await expect.element(row("總覽")).toBeVisible();
      expect(tooSmall()).toEqual([]);
      expect(document.documentElement.scrollWidth).toBe(width);
      await userEvent.click(row("打包清單"));
      await expect.element(noteName("打包清單")).toBeVisible();
      expect(tooSmall()).toEqual([]);
      expect(document.documentElement.scrollWidth).toBe(width);
    },
  );

  test.runIf(inChromium).each([390, 320])(
    "at %ipx the vault menu and the search fit the window",
    async (width) => {
      await showOnPhone(width, 640);
      await emulateTouchScreen();
      await openVaultOf(FILES);
      const fits = (dialog: Element) => {
        const { left, right } = dialog.getBoundingClientRect();
        expect({ left, right }).toEqual({ left: 0, right: width });
        expect(dialog.scrollWidth).toBe(width);
        for (const each of dialog.querySelectorAll("button, [role=menuitem]")) {
          expect(each.getBoundingClientRect().right).toBeLessThanOrEqual(width);
        }
        expect(document.documentElement.scrollWidth).toBe(width);
      };
      await userEvent.click(vaultMenu());
      const sheet = page.getByRole("dialog", { name: "筆記庫選單" });
      await expect.element(sheet).toBeVisible();
      fits(sheet.element());
      await userEvent.keyboard("{Escape}");
      await userEvent.click(row("想法"));
      await expect.element(noteName("想法")).toBeVisible();
      await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
      const search = page.getByRole("dialog", { name: "快速切換" });
      await expect.element(search.getByRole("button", { name: "取消" })).toBeVisible();
      fits(search.element());
    },
  );
});

describe("crossing 720px", () => {
  test("a note open stays open, the sidebar beside it, and the list keeps its batches", async () => {
    await openVaultOf(MANY);
    await scrollTo("筆記100號");
    await userEvent.click(row("筆記100號"));
    await expect.element(noteName("筆記100號")).toBeVisible();
    const first = editor();
    await showOnComputer();
    await expect.element(page.getByRole("complementary")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "側欄" })).toBeVisible();
    await expect.element(row("筆記100號")).toHaveAttribute("aria-current", "page");
    expect(editor()).toBe(first);
    await showOnPhone();
    await expect.element(back()).toBeVisible();
    expect(editor()).toBe(first);
    await userEvent.click(back());
    await expect.element(row("筆記100號")).toBeVisible();
  });

  test("on a folder page and back, ‹ still finds the list where it was", async () => {
    await openVaultOf(MANY);
    await scrollTo("筆記170號");
    const { scrollTop } = listScroller();
    await userEvent.click(page.getByRole("link", { name: "瀏覽目錄" }));
    await expect.element(noteName("筆記庫")).toBeVisible();
    await showOnComputer();
    await expect.element(page.getByRole("tree")).toBeVisible();
    await showOnPhone();
    await expect.element(noteName("筆記庫")).toBeVisible();
    await userEvent.click(back());
    await expect.element(row("筆記170號")).toBeVisible();
    expect(listScroller().scrollTop).toBe(scrollTop);
  });

  test("the list page becomes the sidebar, and the main area asks to pick a note", async () => {
    await openVaultOf(FILES);
    await showOnComputer();
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();
    await expect.element(page.getByRole("complementary")).toBeVisible();
  });
});

describe("commands", () => {
  test("the sidebar's is not there: there is no sidebar", async () => {
    await openVaultOf(FILES);
    await openCommandPalette();
    await userEvent.keyboard("側欄");
    await expect.element(page.getByRole("option", { name: /側欄/ })).not.toBeInTheDocument();
  });
});

test.runIf(inChromium)("no style of the phone layout is for paper, however narrow", async () => {
  await openVaultOf(FILES);
  /** The queries for a narrow window in the app's styles, nested ones too, that hold now. */
  const holding = (rules: CSSRuleList): string[] =>
    Array.from(rules).flatMap((rule) => [
      ...(rule instanceof CSSMediaRule &&
      rule.conditionText.includes("720px") &&
      !rule.conditionText.includes("pointer") &&
      matchMedia(rule.conditionText).matches
        ? [rule.conditionText]
        : []),
      ...("cssRules" in rule && rule.cssRules instanceof CSSRuleList ? holding(rule.cssRules) : []),
    ]);
  const inForce = () =>
    Array.from(document.styleSheets).flatMap(({ cssRules }) => holding(cssRules));
  expect(inForce()).not.toEqual([]);
  await cdp().send("Emulation.setEmulatedMedia", { media: "print" });
  onTestFinished(async () => {
    await cdp().send("Emulation.setEmulatedMedia", { media: "" });
  });
  await expect.poll(inForce).toEqual([]);
});
