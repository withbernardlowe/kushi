import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { inChromium } from "../editor/view/testing.ts";
import {
  addressOf,
  comeBack,
  emulateTouchScreen,
  renderApp,
  segment,
  showOnComputer,
  showOnPhone,
  subfolderChip,
  textsOf,
  unmountApps,
} from "./testing.tsx";

beforeEach(() => showOnPhone());
afterEach(unmountApps);

type App = Awaited<ReturnType<typeof renderApp>>;

const FILES = [
  "想法.md",
  "projects/總覽.md",
  "projects/封面.png",
  "projects/2 月.md",
  "projects/10 月.md",
  "projects/搬家/打包清單.md",
  "projects/搬家/新家/平面圖.md",
  "projects/露營/裝備.md",
  "閱讀/小說.md",
];

/** Renders the app at `path` with these files, and folders with nothing in them, in the vault. */
const open = async (path = "/", files: readonly string[] = FILES, folders = ["projects/空的"]) => {
  const vault = createMemoryVault({
    name: "筆記庫",
    files: Object.fromEntries(files.map((file) => [file, "原本的\n"])),
    folders,
  });
  const { router } = await renderApp(path, fakeVaultSource({ start: { _tag: "Ready", vault } }));
  return { vault, router };
};

const contents = () => page.getByRole("navigation", { name: "目錄的內容" });
const row = (name: string) => contents().getByRole("link", { name, exact: true });
const folderRow = (name: string) => row(`${name}，目錄`);
const title = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const browse = () => page.getByRole("link", { name: "瀏覽目錄" });
const up = () => page.getByRole("button", { name: "回到上一層" });
const toList = () => page.getByRole("button", { name: "回到清單" });
const more = () => page.getByRole("button", { name: "這個目錄的選單" });
const newNote = () => page.getByRole("button", { name: "新增筆記", exact: true });
const nameBox = () => page.getByRole("textbox", { name: "新的名稱" });
const rowsShown = () => textsOf(".folder-page-row");
const scroller = () =>
  document.querySelector(".folder-page .sidebar-body") ?? panic("no folder page");
const choose = async (item: string) => {
  await userEvent.click(more());
  await userEvent.click(page.getByRole("menuitem", { name: item, exact: true }));
};
const indexIn = ({ history }: App["router"]) =>
  // oxlint-disable-next-line eslint/no-underscore-dangle -- the name is the router's.
  history.location.state.__TSR_index;

describe("the folder page", () => {
  test("opens from the list at the filter folder, its folders first, in the file tree's order", async () => {
    const { router } = await open();
    await userEvent.click(subfolderChip("projects"));
    await userEvent.click(browse());
    await expect.element(title("projects")).toBeVisible();
    expect(addressOf(router)).toBe("/f/projects");
    expect(rowsShown()).toEqual(["空的", "搬家", "露營", "2 月", "10 月", "封面.png", "總覽"]);
    expect(document.querySelector(".folder-page-path")?.textContent).toBe("筆記庫 / projects");
  });

  test("opens at the top of the vault when the list is not narrowed", async () => {
    const { router } = await open();
    await userEvent.click(browse());
    await expect.element(title("筆記庫")).toBeVisible();
    expect(addressOf(router)).toBe("/f");
    expect(rowsShown()).toEqual(["閱讀", "projects", "想法"]);
    await userEvent.click(toList());
    await expect.element(browse()).toBeVisible();
    expect(addressOf(router)).toBe("/");
  });

  test("a note in it opens; a file that is no note does not", async () => {
    const { router } = await open("/f/projects");
    await expect.element(contents().getByText("封面.png")).toBeVisible();
    expect(contents().getByRole("link", { name: /封面/ }).query()).toBeNull();
    await userEvent.click(row("總覽"));
    await expect.element(title("總覽")).toBeVisible();
    expect(addressOf(router)).toBe("/n/projects/總覽.md");
  });

  test("an empty one says so", async () => {
    await open("/f/projects/空的");
    await expect.element(page.getByText("這裡是空的。")).toBeVisible();
  });

  test("＋ makes the note in it, whatever the list is narrowed to", async () => {
    const { vault, router } = await open();
    await userEvent.click(subfolderChip("閱讀"));
    await router.navigate({ to: "/f/$", params: { _splat: "projects/空的" } });
    await expect.element(title("空的")).toBeVisible();
    await userEvent.click(newNote());
    await expect.poll(() => addressOf(router)).toBe("/n/projects/空的/未命名.md");
    expect(vault.textOf("projects/空的/未命名.md")).toBe("");
    await expect.element(page.getByRole("textbox", { name: "筆記名稱" })).toHaveFocus();
    router.history.back();
    await expect.element(row("未命名")).toBeVisible();
  });

  test("one that is not there says so in a heading, and ‹ goes to the closest above it", async () => {
    const { router } = await open("/f/projects/沒有/更深");
    await expect.element(title("找不到目錄")).toHaveFocus();
    expect(more().query()).toBeNull();
    expect(newNote().query()).toBeNull();
    await userEvent.click(up());
    await expect.element(title("projects")).toBeVisible();
    expect(addressOf(router)).toBe("/f/projects");
    expect(indexIn(router)).toBe(0);
  });

  test("one deleted elsewhere while it is open says so", async () => {
    const { vault } = await open("/f/閱讀");
    await expect.element(row("小說")).toBeVisible();
    vault.deleteOutside("閱讀/小說.md");
    comeBack();
    await expect.element(title("找不到目錄")).toBeVisible();
  });

  test("a folder whose name ends in .md is a folder", async () => {
    await open("/f/版本.md", ["版本.md/初稿.md"]);
    await expect.element(title("版本.md")).toBeVisible();
    await expect.element(row("初稿")).toBeVisible();
    expect(page.getByRole("button", { name: "這篇筆記的選單" }).query()).toBeNull();
  });

  test("names the address bar has to encode open too", async () => {
    const { router } = await open("/f", ["100% #1?/二.md"]);
    await userEvent.click(folderRow("100% #1?"));
    await expect.element(row("二")).toBeVisible();
    await userEvent.click(up());
    await expect.element(folderRow("100% #1?")).toBeVisible();
    expect(indexIn(router)).toBe(0);
  });
});

describe("‹ and the system's back", () => {
  test("each go up one of the folders gone down into, then to the list", async () => {
    const { router } = await open();
    await userEvent.click(browse());
    await userEvent.click(folderRow("projects"));
    await userEvent.click(folderRow("搬家"));
    await expect.element(title("搬家")).toBeVisible();
    expect(indexIn(router)).toBe(3);

    router.history.back();
    await expect.element(title("projects")).toBeVisible();
    await userEvent.click(folderRow("搬家"));
    await userEvent.click(up());
    await expect.element(title("projects")).toBeVisible();
    expect(indexIn(router)).toBe(2);
    await userEvent.click(up());
    await expect.element(title("筆記庫")).toBeVisible();
    await userEvent.click(toList());
    await expect.element(browse()).toBeVisible();
    expect(indexIn(router)).toBe(0);
  });

  test("‹ goes up past where it was opened, and the history does not grow", async () => {
    const { router } = await open();
    await userEvent.click(subfolderChip("projects"));
    await userEvent.click(subfolderChip("搬家"));
    for (let time = 0; time < 2; time += 1) {
      await userEvent.click(browse());
      await expect.element(title("搬家")).toBeVisible();
      await userEvent.click(up());
      await expect.element(title("projects")).toBeVisible();
      await userEvent.click(folderRow("搬家"));
      await userEvent.click(up());
      await expect.element(title("projects")).toBeVisible();
      expect(indexIn(router)).toBe(1);
      await userEvent.click(up());
      await userEvent.click(toList());
      await expect.element(browse()).toBeVisible();
      expect(indexIn(router)).toBe(0);
    }
  });

  test("opened from its address, with nothing before it, ‹ stays in Kushi up to the list", async () => {
    const { router } = await open("/f/projects/搬家");
    await userEvent.click(up());
    await expect.element(title("projects")).toBeVisible();
    await userEvent.click(up());
    await expect.element(title("筆記庫")).toBeVisible();
    await userEvent.click(toList());
    await expect.element(browse()).toBeVisible();
    expect(addressOf(router)).toBe("/");
    expect(indexIn(router)).toBe(0);
  });

  test("back up, the folder is where it was scrolled to, the focus on the row come from", async () => {
    const folders = Array.from({ length: 60 }, (_, index) => `第${index + 1}個/筆記.md`);
    const { router } = await open("/f", folders);
    const deep = () => folderRow("第50個");
    await expect.element(deep()).toBeInTheDocument();
    scroller().scrollTop = 1200;
    deep().element().scrollIntoView({ block: "center" });
    const { scrollTop } = scroller();
    await userEvent.click(deep());
    await expect.element(title("第50個")).toHaveFocus();
    expect(scroller().scrollTop).toBe(0);
    await userEvent.click(row("筆記"));
    await expect.element(title("筆記")).toBeVisible();
    router.history.back();
    await expect.element(row("筆記")).toHaveFocus();
    await userEvent.click(up());
    await expect.element(deep()).toHaveFocus();
    expect(scroller().scrollTop).toBe(scrollTop);
  });
});

describe("back to a page whose note or folder was moved meanwhile", () => {
  const renameTo = async (name: string) => {
    await choose("改名");
    await expect.element(nameBox()).toHaveFocus();
    await userEvent.keyboard(`${name}{Enter}`);
    await expect.element(title(name)).toBeVisible();
  };

  test("the note is found in the folder's new name, and so are the pages further back", async () => {
    const { router } = await open("/n/projects/搬家/打包清單.md");
    await router.navigate({ to: "/f/$", params: { _splat: "projects/搬家/新家" } });
    await expect.element(row("平面圖")).toBeVisible();
    await router.navigate({ to: "/f/$", params: { _splat: "projects/搬家" } });
    await expect.element(row("打包清單")).toBeVisible();
    await renameTo("遷居");
    await renameTo("搬遷");
    await userEvent.click(up());
    await expect.element(title("projects")).toBeVisible();
    await renameTo("專案");

    router.history.back();
    await expect.element(title("新家")).toBeVisible();
    await expect.poll(() => addressOf(router)).toBe("/f/專案/搬遷/新家");
    router.history.back();
    await expect.element(title("打包清單")).toBeVisible();
    await expect.poll(() => addressOf(router)).toBe("/n/專案/搬遷/打包清單.md");
    expect(indexIn(router)).toBe(0);
  });

  test("the note is found where the folder was moved to", async () => {
    const { router } = await open("/n/projects/露營/裝備.md");
    await router.navigate({ to: "/f/$", params: { _splat: "projects/露營" } });
    await choose("搬移到…");
    await userEvent.keyboard("閱讀{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/f/閱讀/露營");
    router.history.back();
    await expect.element(title("裝備")).toBeVisible();
    await expect.poll(() => addressOf(router)).toBe("/n/閱讀/露營/裝備.md");
  });

  test("a note there now, at an address another one had, is the one that opens", async () => {
    const { vault, router } = await open("/n/projects/露營/裝備.md");
    await router.navigate({ to: "/f/$", params: { _splat: "projects/露營" } });
    await expect.element(row("裝備")).toBeVisible();
    await renameTo("野營");
    vault.writeOutside("projects/露營/裝備.md", "另一篇\n");
    router.history.back();
    await expect.element(page.getByText("另一篇")).toBeVisible();
    expect(addressOf(router)).toBe("/n/projects/露營/裝備.md");
  });
});

describe("⋯", () => {
  test("has what the file tree's menu of a folder has; at the top of the vault, of the blank space", async () => {
    await open("/f/projects");
    await userEvent.click(more());
    const items = () =>
      Array.from(
        document.querySelectorAll("dialog[open] [role=menuitem]"),
        (item) => item.firstChild?.textContent,
      );
    expect(items()).toEqual(["新增筆記", "新增目錄", "改名", "搬移到…", "刪除"]);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(up());
    await expect.element(title("筆記庫")).toBeVisible();
    await userEvent.click(more());
    expect(items()).toEqual(["新增筆記", "新增目錄"]);
  });

  test("新增目錄 names the folder in the list first, and it is made there", async () => {
    const { router } = await open("/f/projects");
    await choose("新增目錄");
    await expect.element(nameBox()).toHaveFocus();
    await userEvent.keyboard("搬家");
    await expect.element(page.getByText("這個目錄裡已經有「搬家」。")).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}園藝{Enter}");
    await expect.element(folderRow("園藝")).toHaveFocus();
    expect(nameBox().query()).toBeNull();
    expect(addressOf(router)).toBe("/f/projects");
    await userEvent.click(folderRow("園藝"));
    await expect.element(page.getByText("這裡是空的。")).toBeVisible();
  });

  test("改名 stays on the folder under its new name, and a page of it further back does too", async () => {
    const { vault, router } = await open("/f");
    await userEvent.click(folderRow("projects"));
    await userEvent.click(folderRow("搬家"));
    await choose("改名");
    await expect.element(nameBox()).toHaveValue("搬家");
    await userEvent.keyboard("新家搬遷{Enter}");
    await expect.element(title("新家搬遷")).toBeVisible();
    await expect.poll(() => addressOf(router)).toBe("/f/projects/新家搬遷");
    await expect.element(row("打包清單")).toBeVisible();
    expect(vault.textOf("projects/新家搬遷/打包清單.md")).toBe("原本的\n");
    expect(indexIn(router)).toBe(2);
    await userEvent.click(up());
    await expect.element(folderRow("新家搬遷")).toBeVisible();
    expect(indexIn(router)).toBe(1);
  });

  test("typing a name leaves the top bar there, and the next note has its own", async () => {
    await open("/f/projects");
    await choose("新增目錄");
    await userEvent.keyboard("園藝");
    const topBar = page.getByRole("banner");
    await expect.element(topBar).toHaveAttribute("data-immersed", "false");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(row("總覽"));
    await expect.element(title("總覽")).toBeVisible();
    await expect.element(topBar).toHaveAttribute("data-immersed", "false");
  });

  test("改名 left with Esc leaves it as it was", async () => {
    await open("/f/projects");
    await choose("改名");
    await userEvent.keyboard("別的{Escape}");
    expect(nameBox().query()).toBeNull();
    await expect.element(title("projects")).toBeVisible();
    await expect.element(more()).toHaveFocus();
  });

  test("搬移到… stays on the folder where it is now, ‹ going up from there", async () => {
    const { router } = await open("/f/projects");
    await userEvent.click(folderRow("露營"));
    await choose("搬移到…");
    await userEvent.keyboard("閱讀{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/f/閱讀/露營");
    await expect.element(row("裝備")).toBeVisible();
    await userEvent.click(up());
    await expect.element(title("閱讀")).toBeVisible();
    await expect.element(folderRow("露營")).toBeVisible();
  });

  test("刪除 asks first, then goes up", async () => {
    const { vault, router } = await open("/f/projects");
    await userEvent.click(folderRow("露營"));
    await choose("刪除");
    const dialog = page.getByRole("dialog", { name: /^刪除目錄「露營」/ });
    await userEvent.click(dialog.getByRole("button", { name: "取消" }));
    await expect.element(more()).toHaveFocus();
    await choose("刪除");
    await userEvent.click(dialog.getByRole("button", { name: "刪除" }));
    await expect.element(title("projects")).toBeVisible();
    expect(addressOf(router)).toBe("/f/projects");
    expect(indexIn(router)).toBe(0);
    await expect.element(folderRow("露營")).not.toBeInTheDocument();
    expect(vault.textOf("projects/露營/裝備.md")).toBeUndefined();
  });

  test("closes on the system's back, the folder staying", async () => {
    const { router } = await open("/f/projects");
    await userEvent.click(more());
    await expect.element(page.getByRole("dialog", { name: "這個目錄的選單" })).toBeVisible();
    router.history.back();
    await expect.element(more()).toHaveFocus();
    expect(addressOf(router)).toBe("/f/projects");
  });
});

describe("the rest of a folder's files, from its menu on a note", () => {
  test("are on its folder page, right after the note", async () => {
    const many = Array.from({ length: 40 }, (_, index) => `很多/第${index}篇.md`);
    const { router } = await open("/n/很多/第0篇.md", many);
    await userEvent.click(segment("很多"));
    await userEvent.click(page.getByRole("menuitem", { name: "還有 10 篇" }));
    await expect.element(title("很多")).toBeVisible();
    expect(addressOf(router)).toBe("/f/很多");
    expect(rowsShown()).toHaveLength(40);
    router.history.back();
    await expect.element(title("第0篇")).toBeVisible();
  });
});

describe("on a computer's window", () => {
  const treeRow = (name: string) => page.getByRole("treeitem", { name, exact: true });

  test("the address opens the file tree down to the folder, the focus on its row", async () => {
    await showOnComputer();
    localStorage.setItem("kushi-sidebar", "closed");
    await open("/f/projects/搬家");
    await expect.element(treeRow("搬家")).toHaveFocus();
    await expect.element(treeRow("搬家")).toHaveAttribute("aria-expanded", "true");
    await expect.element(treeRow("打包清單.md")).toBeVisible();
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();
    expect(document.querySelector(".breadcrumb")?.textContent).toBe("筆記庫");
  });

  test("a folder that is not there is said in the main area", async () => {
    await showOnComputer();
    await open("/f/沒有");
    await expect.element(title("找不到目錄")).toBeVisible();
    await expect.element(treeRow("projects")).toBeVisible();
  });

  test("crossing 720px to and fro keeps the folder, renamed in between or not", async () => {
    const { router } = await open();
    await userEvent.click(browse());
    await userEvent.click(folderRow("projects"));
    await expect.element(title("projects")).toBeVisible();
    await showOnComputer();
    await expect.element(treeRow("projects")).toHaveFocus();
    expect(contents().query()).toBeNull();
    await showOnPhone();
    await expect.element(folderRow("搬家")).toBeVisible();
    await showOnComputer();
    await expect.element(treeRow("projects")).toHaveFocus();
    await userEvent.keyboard("{F2}專案{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/f/專案");
    await showOnPhone();
    await expect.element(title("專案")).toBeVisible();
    await userEvent.click(up());
    await userEvent.click(toList());
    await expect.element(browse()).toBeVisible();
    expect(indexIn(router)).toBe(0);
  });
});

describe("what a finger needs", () => {
  test.runIf(inChromium).each([390, 320])(
    "at %ipx everything is at least 44px, and the page does not scroll sideways",
    async (width) => {
      await showOnPhone(width, 640);
      await emulateTouchScreen();
      const long = "很長很長很長很長的目錄名稱/再一個很長很長很長的目錄名稱";
      await open(`/f/${long}`, [
        `${long}/很長很長很長很長很長很長很長很長很長的筆記.md`,
        `${long}/下面/a.md`,
      ]);
      await expect.element(folderRow("下面")).toBeVisible();
      const tooSmall = () =>
        Array.from(document.querySelectorAll("button, a[href], input")).flatMap((each) => {
          if (!each.checkVisibility({ visibilityProperty: true })) return [];
          const { width: across, height } = each.getBoundingClientRect();
          return across >= 44 && height >= 44 ? [] : [`${each.textContent} ${across}×${height}`];
        });
      expect(tooSmall()).toEqual([]);
      expect(document.documentElement.scrollWidth).toBe(width);
      expect(scroller().scrollWidth).toBe(width);
      await choose("改名");
      await expect.element(nameBox()).toHaveFocus();
      expect(tooSmall()).toEqual([]);
      expect(getComputedStyle(nameBox().element()).fontSize).toBe("16px");
    },
  );
});
