import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import type { ResumeOutcome } from "../adapters/vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import {
  createSampleVault,
  SAMPLE_NOTE,
  SAMPLE_NOTE_PATH,
} from "@kushi/core/core/vault/sample-vault.ts";
import { withoutNoteExtension } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, openVaultOf, renderApp, showFileTreeIn } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("我的筆記", "別的", "v", "另一個筆記庫", "筆記庫"));

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

const noVault = (pick?: "sample") =>
  fakeVaultSource(
    pick === "sample" ? { pick: () => ({ _tag: "Opened", vault: createSampleVault() }) } : {},
  );
const sampleReady = (vault = createSampleVault()) =>
  fakeVaultSource({ start: { _tag: "Ready", vault } });

const sidebar = () => page.getByRole("complementary");
const tree = () => page.getByRole("navigation", { name: "目錄樹" });
/** A row of the file tree, by its name: a note's has no `.md`. */
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const SAMPLE_NOTE_NAME = withoutNoteExtension(SAMPLE_NOTE_PATH);
const rowNames = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>("[data-entry-path]"),
    (element) => element.dataset["entryPath"],
  );
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");

const openFolderButton = () => page.getByRole("button", { name: "開啟電腦上的目錄" });

describe("before a vault is open", () => {
  test("with no vault yet, the vault list says what to do and offers 開啟電腦上的目錄, with no sidebar", async () => {
    await renderApp("/", noVault());
    await expect.element(page.getByText("選一個裝 Markdown 檔案的目錄當作筆記庫。")).toBeVisible();
    await expect.element(openFolderButton()).toBeVisible();
    expect(sidebar().query()).toBeNull();
  });

  test("cancelling the folder picker leaves the screen as it was", async () => {
    await renderApp("/", noVault());
    await userEvent.click(openFolderButton());
    await expect.element(openFolderButton()).toBeVisible();
    expect(sidebar().query()).toBeNull();
  });

  test("a browser that cannot open folders says so, and offers no folder to open", async () => {
    await renderApp("/", fakeVaultSource({ canOpenFolders: false }));
    await expect
      .element(page.getByText("這個瀏覽器不能開啟電腦上的目錄。請改用 Chrome 或 Edge。"))
      .toBeVisible();
    expect(openFolderButton().query()).toBeNull();
    expect(sidebar().query()).toBeNull();
  });
});

describe("coming back to the vault opened last time", () => {
  const needsPermission = (open?: () => ResumeOutcome) =>
    fakeVaultSource({
      folders: [{ name: "我的筆記", ...(open !== undefined && { open }) }],
      pick: () => ({
        _tag: "Opened",
        vault: createMemoryVault({ name: "別的", files: { "別的.md": "" } }),
      }),
    });
  const folderRow = () => page.getByRole("button", { name: "我的筆記" });

  test("still allowed, it shows the file tree straight away and opens the note in the address", async () => {
    await renderApp("/n/日記/2026-12-10.md", sampleReady());
    await expect.element(tree()).toBeVisible();
    await expect.poll(editorText).toBe("# 2026-12-10\n\n今天把側欄做出來了。\n");
  });

  test("needing the browser's permission again, the vault list shows the folder, in local mode", async () => {
    await renderApp("/", needsPermission());
    await expect.element(folderRow()).toBeVisible();
    await expect.element(folderRow()).toHaveAccessibleDescription("本機模式");
    await expect.element(openFolderButton()).toBeVisible();
    expect(sidebar().query()).toBeNull();
  });

  test("opening the folder and being allowed opens the vault, at the address it was opened at", async () => {
    const { router } = await renderApp(
      "/n/日記/2026-12-10.md",
      needsPermission(() => ({ _tag: "Resumed", vault: createSampleVault() })),
    );
    await userEvent.click(folderRow());
    await expect.element(tree()).toBeVisible();
    await expect.poll(editorText).toBe("# 2026-12-10\n\n今天把側欄做出來了。\n");
    expect(addressOf(router)).toBe("/n/日記/2026-12-10.md");
  });

  test("being refused leaves the screen as it was, to ask again", async () => {
    let asked = 0;
    await renderApp(
      "/",
      needsPermission(() => {
        asked += 1;
        return { _tag: "Denied" };
      }),
    );
    await userEvent.click(folderRow());
    await expect.poll(() => asked).toBe(1);
    await userEvent.click(folderRow());
    await expect.poll(() => asked).toBe(2);
    expect(sidebar().query()).toBeNull();
  });

  test("a folder gone by the time it is opened leaves the list, saying so", async () => {
    await renderApp(
      "/",
      needsPermission(() => ({ _tag: "Gone" })),
    );
    await userEvent.click(folderRow());
    await expect
      .element(page.getByText("找不到電腦上的「我的筆記」目錄，可能已經被刪除或搬走。"))
      .toBeVisible();
    expect(folderRow().query()).toBeNull();
  });

  test("開啟電腦上的目錄 opens the folder picked instead", async () => {
    await renderApp("/", needsPermission());
    await userEvent.click(openFolderButton());
    await expect.element(tree()).toBeVisible();
    await expect.element(row("別的")).toBeVisible();
  });
});

describe("opening a vault", () => {
  test("shows the sidebar with the file tree, and asks to pick a note", async () => {
    await renderApp("/", noVault("sample"));
    await userEvent.click(openFolderButton());
    await expect.element(tree()).toBeVisible();
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();
    expect(openFolderButton().query()).toBeNull();
  });

  test("keeps the address it was opened at, so a note in it opens", async () => {
    const { router } = await renderApp("/n/日記/2026-12-10.md", noVault("sample"));
    await userEvent.click(openFolderButton());
    await expect.poll(editorText).toBe("# 2026-12-10\n\n今天把側欄做出來了。\n");
    expect(addressOf(router)).toBe("/n/日記/2026-12-10.md");
  });
});

describe("the file tree", () => {
  test("starts with every folder closed, folders first, hidden entries left out", async () => {
    await renderApp("/", sampleReady());
    await expect.element(tree()).toBeVisible();
    // Chinese names in stroke order (日 4, 收 6, 附 8, 專 11; 一 1, 在 6), then Latin.
    expect(rowNames()).toEqual([
      "日記",
      "收件匣",
      "附件",
      "專案",
      "一個名字很長很長很長很長很長很長的筆記，長到側欄放不下.md",
      "在咖啡店寫字的一年.md",
      "README.md",
    ]);
  });

  test("opens and closes a folder when it is clicked, numbers in order", async () => {
    await renderApp("/", sampleReady());
    const diary = row("日記");
    await userEvent.click(diary);
    await expect.element(diary).toHaveAttribute("aria-expanded", "true");
    expect(rowNames()).toContain("日記/2026-12-9.md");
    expect(rowNames().filter((path) => path?.startsWith("日記/"))).toEqual([
      "日記/2026-12-9.md",
      "日記/2026-12-10.md",
      "日記/2026-12-11.md",
    ]);
    await userEvent.click(diary);
    await expect.element(diary).toHaveAttribute("aria-expanded", "false");
    expect(rowNames()).not.toContain("日記/2026-12-9.md");
  });

  test("lists files that are not notes, but clicking one does nothing", async () => {
    const { router } = await renderApp("/", sampleReady());
    await userEvent.click(row("附件"));
    const image = row("咖啡豆.jpg");
    await expect.element(image).toBeVisible();
    await expect.element(row("咖啡豆.jpg")).toHaveAttribute("aria-disabled", "true");
    // Forced: Playwright waits for an aria-disabled row to be enabled.
    await userEvent.click(image, { force: true });
    expect(addressOf(router)).toBe("/");
  });
});

describe("the file tree from the keyboard", () => {
  const focused = () => {
    const element = document.activeElement;
    return element instanceof HTMLElement ? element.dataset["entryPath"] : undefined;
  };

  /**
   * Tabs past the top bar's ☰, and, when a note in one folder is open, that
   * folder in the breadcrumb and ⋯, and the sidebar's vault menu, 搜尋,
   * 任務 and ‹ 最近修改, into the tree.
   */
  const tabIntoTree = async (noteOpen = false) => {
    await userEvent.tab();
    if (noteOpen) {
      await userEvent.tab();
      await userEvent.tab();
    }
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab();
  };

  test("is one Tab stop, on the first row at first", async () => {
    await renderApp("/", sampleReady());
    await expect.element(tree()).toBeVisible();
    await tabIntoTree();
    expect(focused()).toBe("日記");
    await userEvent.tab();
    expect(tree().element().contains(document.activeElement)).toBe(false);
  });

  test("↓ and ↑ move a row at a time, stopping on files that are not notes too", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(row("附件"));
    expect(focused()).toBe("附件");
    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("附件/咖啡豆.jpg");
    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("附件/咖啡杯.png");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(focused()).toBe("專案");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(focused()).toBe("附件");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(focused()).toBe("日記");
  });

  test("Home and End reach a file that is not a note at either end", async () => {
    const vault = createMemoryVault({
      name: "v",
      files: { "a.png": "", "b.md": "", "c.pdf": "" },
    });
    await renderApp("/", sampleReady(vault));
    await userEvent.click(row("b"));
    await userEvent.keyboard("{End}");
    expect(focused()).toBe("c.pdf");
    await userEvent.keyboard("{Home}");
    expect(focused()).toBe("a.png");
  });

  test("Enter on a file that is not a note does nothing", async () => {
    const { router } = await renderApp("/", sampleReady());
    await userEvent.click(row("附件"));
    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("附件/咖啡豆.jpg");
    await userEvent.keyboard("{Enter}");
    expect(focused()).toBe("附件/咖啡豆.jpg");
    expect(addressOf(router)).toBe("/");
  });

  test("a file that is not a note never becomes the Tab stop", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(row("附件"));
    await userEvent.keyboard("{ArrowDown}");
    expect(focused()).toBe("附件/咖啡豆.jpg");
    await userEvent.tab();
    expect(tree().element().contains(document.activeElement)).toBe(false);
    await userEvent.tab({ shift: true });
    expect(focused()).toBe("附件");
  });

  test("→ opens a folder, then goes into it; ← goes back up, then closes it", async () => {
    await renderApp("/", sampleReady());
    await tabIntoTree();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "true");
    expect(focused()).toBe("日記");
    await userEvent.keyboard("{ArrowRight}");
    expect(focused()).toBe("日記/2026-12-9.md");
    await userEvent.keyboard("{ArrowLeft}");
    expect(focused()).toBe("日記");
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "false");
  });

  test("Enter opens the note on the focused row, and opens or closes a folder", async () => {
    const { router } = await renderApp("/", sampleReady());
    await tabIntoTree();
    await userEvent.keyboard("{Enter}");
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect.poll(editorText).toBe("# 2026-12-10\n\n今天把側欄做出來了。\n");
    expect(addressOf(router)).toBe("/n/日記/2026-12-10.md");
  });

  test("the Tab stop is the open note when there is one", async () => {
    await renderApp("/n/日記/2026-12-11.md", sampleReady());
    await expect.element(row("2026-12-11")).toHaveAttribute("aria-current", "page");
    await tabIntoTree(true);
    expect(focused()).toBe("日記/2026-12-11.md");
  });

  test("tells a screen reader each row's level and whether a folder is open", async () => {
    await renderApp("/n/專案/Kushi/設計.md", sampleReady());
    await expect.element(row("設計")).toHaveAttribute("aria-level", "3");
    await expect.element(row("Kushi")).toHaveAttribute("aria-level", "2");
    await expect.element(row("專案")).toHaveAttribute("aria-level", "1");
    await expect.element(row("專案")).toHaveAttribute("aria-expanded", "true");
    await expect.element(row("讀書會")).toHaveAttribute("aria-expanded", "false");
    expect(row("設計").element().hasAttribute("aria-expanded")).toBe(false);
  });
});

describe("how file tree rows look", () => {
  /** The colour a token resolves to here, as computed styles give it. */
  const token = (name: string) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    tree().element().append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  };

  /** Where what `row` says starts, from the left of the window. */
  const textLeft = (name: string) => {
    const texts = document.createTreeWalker(row(name).element(), NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    range.selectNodeContents(texts.nextNode() ?? panic(`${name} has no text`));
    return range.getBoundingClientRect().left;
  };
  const chevronOf = (name: string) =>
    row(name).element().querySelector("svg") ?? panic(`${name} has no chevron`);
  /** Which way the chevron before `name` points: › is taller than wide, ⌄ wider than tall. */
  const chevronPoints = (name: string) => {
    const path = chevronOf(name).querySelector("path") ?? panic("an empty chevron");
    const { width, height } = path.getBoundingClientRect();
    return width > height ? "down" : "right";
  };

  test("a note's name has no .md, any other file's its extension, faint; the title has the whole name", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(row("附件"));
    const readme = row("README").element();
    expect(readme.textContent).toBe("README");
    expect(readme.getAttribute("title")).toBe("README.md");
    const image = row("咖啡豆.jpg").element();
    expect(image.textContent).toBe("咖啡豆.jpg");
    expect(image.getAttribute("title")).toBe("咖啡豆.jpg");
  });

  test("a folder has a chevron before its name, right when closed and down when open", async () => {
    await renderApp("/", sampleReady());
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "false");
    expect(chevronPoints("日記")).toBe("right");
    expect(chevronOf("日記").getBoundingClientRect().right).toBeLessThan(textLeft("日記"));
    // aria-expanded says it already.
    expect(chevronOf("日記").getAttribute("aria-hidden")).toBe("true");

    await userEvent.click(chevronOf("日記"));
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "true");
    expect(chevronPoints("日記")).toBe("down");
    await userEvent.click(chevronOf("日記"));
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "false");
    expect(chevronPoints("日記")).toBe("right");
  });

  test("a note's name starts where a folder's at the same level does, 1.25em further in at each", async () => {
    await renderApp("/n/專案/Kushi/設計.md", sampleReady());
    await expect.element(row("設計")).toBeVisible();
    await userEvent.click(row("附件"));
    expect(textLeft("README")).toBeCloseTo(textLeft("日記"), 0);
    expect(textLeft("咖啡豆.jpg")).toBeCloseTo(textLeft("Kushi"), 0);
    expect(textLeft("Kushi") - textLeft("專案")).toBeCloseTo(1.25 * 13, 0);
    expect(textLeft("設計") - textLeft("Kushi")).toBeCloseTo(1.25 * 13, 0);
  });

  test("a folder and a note of the same name differ, on screen and to a screen reader", async () => {
    await openVaultOf(["收件匣/a.md", "收件匣.md"]);
    await expect.element(row("收件匣").first()).toBeVisible();
    const [folder, note] = row("收件匣").elements();
    if (folder === undefined || note === undefined) panic("not both listed");
    expect(folder.querySelector("svg")).not.toBeNull();
    expect(note.querySelector("svg")).toBeNull();
    expect(Number(getComputedStyle(folder).fontWeight)).toBeGreaterThan(
      Number(getComputedStyle(note).fontWeight),
    );
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(note.hasAttribute("aria-expanded")).toBe(false);
  });

  test("the box a name is typed in has its text where the names at its level start", async () => {
    await renderApp("/", sampleReady());
    await expect.element(row("README")).toBeVisible();
    const nameLeft = textLeft("README");
    const box = page.getByRole("textbox", { name: "新的名稱" });
    const boxTextLeft = () => {
      const element = box.element();
      const { borderLeftWidth, paddingLeft } = getComputedStyle(element);
      return (
        element.getBoundingClientRect().left +
        Number.parseFloat(borderLeftWidth) +
        Number.parseFloat(paddingLeft)
      );
    };
    row("README").element().focus();
    await userEvent.keyboard("{F2}");
    await expect.element(box).toHaveValue("README.md");
    expect(boxTextLeft()).toBeCloseTo(nameLeft, 0);
    await userEvent.keyboard("{Escape}");

    await userEvent.click(row("日記"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: "新增目錄" }));
    await expect.element(box).toHaveValue("未命名目錄");
    expect(boxTextLeft()).toBeCloseTo(textLeft("2026-12-9"), 0);
  });

  test("a file that is not a note is faint all over, with no pointer", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(row("附件"));
    const image = row("咖啡豆.jpg").element();
    expect(getComputedStyle(image).color).toBe(token("--ink-faint"));
    expect(getComputedStyle(image).cursor).toBe("default");
    // Reached by the arrow keys, never by Tab.
    expect(image.getAttribute("tabindex")).toBe("-1");
  });

  test("a long name is cut short with …, and the whole name is its title", async () => {
    await renderApp("/", sampleReady());
    const name = "一個名字很長很長很長很長很長很長的筆記，長到側欄放不下.md";
    const long = row(withoutNoteExtension(name)).element();
    expect(long.getAttribute("title")).toBe(name);
    expect(getComputedStyle(long).textOverflow).toBe("ellipsis");
    expect(long.scrollWidth).toBeGreaterThan(long.clientWidth);
    expect(sidebar().element().getBoundingClientRect().width).toBe(240);
  });
});

describe("which folders are open", () => {
  const isOpen = (name: string) => row(name).element().getAttribute("aria-expanded");

  test("stays as it was when the app is rendered again", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(row("日記"));
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "true");
    document.body.replaceChildren();

    await renderApp("/", sampleReady());
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "true");
    expect(isOpen("專案")).toBe("false");
  });

  test("is remembered for each vault on its own", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(row("日記"));
    document.body.replaceChildren();

    const other = createMemoryVault({ name: "另一個筆記庫", files: { "日記/a.md": "" } });
    await renderApp("/", sampleReady(other));
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "false");
  });

  test("opens the folders above a deep note opened from its address", async () => {
    await renderApp("/n/專案/Kushi/設計.md", sampleReady());
    await expect.element(row("設計")).toHaveAttribute("aria-current", "page");
    expect(isOpen("專案")).toBe("true");
    expect(isOpen("Kushi")).toBe("true");
    expect(isOpen("讀書會")).toBe("false");
  });

  test("keeps a folder the writer closed closed while the note in it stays open", async () => {
    await renderApp("/n/日記/2026-12-10.md", sampleReady());
    const diary = row("日記");
    await expect.element(diary).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(diary);
    window.dispatchEvent(new FocusEvent("focus"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(diary).toHaveAttribute("aria-expanded", "false");
  });
});

describe("changes made outside Kushi", () => {
  test("show in the file tree when the window gets focus back", async () => {
    const vault = createSampleVault();
    await renderApp("/n/README.md", sampleReady(vault));
    await expect.element(tree()).toBeVisible();
    vault.writeOutside("從 Obsidian 來的.md", "# 新的\n");
    vault.deleteOutside("README.md");
    expect(rowNames()).toContain("README.md");

    window.dispatchEvent(new FocusEvent("focus"));
    await expect.poll(rowNames).toContain("從 Obsidian 來的.md");
    expect(rowNames()).not.toContain("README.md");
  });
});

describe("opening a note", () => {
  test("clicking a note opens it in the editor at /n/<path>, marked as current", async () => {
    const { router } = await renderApp("/", sampleReady());
    await userEvent.click(row(SAMPLE_NOTE_NAME));
    await expect.poll(editorText).toBe(SAMPLE_NOTE);
    expect(addressOf(router)).toBe(`/n/${SAMPLE_NOTE_PATH}`);
    await expect.element(row(SAMPLE_NOTE_NAME)).toHaveAttribute("aria-current", "page");
    expect(page.getByText("從左邊選一篇筆記。").query()).toBeNull();
  });

  test("going back opens the note before", async () => {
    const { router } = await renderApp("/", sampleReady());
    await userEvent.click(row("README"));
    await expect.poll(editorText).toBe("# 我的筆記\n");
    await userEvent.click(row("日記"));
    await userEvent.click(row("2026-12-11"));
    await expect.poll(editorText).toBe("# 2026-12-11\n");
    await expect.element(row("README")).not.toHaveAttribute("aria-current");

    router.history.back();
    await expect.poll(editorText).toBe("# 我的筆記\n");
    expect(addressOf(router)).toBe("/n/README.md");
    router.history.forward();
    await expect.poll(editorText).toBe("# 2026-12-11\n");
  });

  test("an address to a note opens it straight away", async () => {
    await renderApp("/n/專案/Kushi/設計.md", sampleReady());
    await expect.poll(editorText).toBe("# 設計\n\n一切從筆記出發。\n");
  });

  test.each([
    ["no such file", "/n/日記/沒有這篇.md"],
    ["a folder", "/n/日記"],
    ["a file that is not a note", "/n/附件/咖啡豆.jpg"],
    ["no path at all", "/n/"],
  ])("an address to %s says the note is not found", async (_, path) => {
    await renderApp(path, sampleReady());
    await expect.element(page.getByText("找不到筆記")).toBeVisible();
    expect(document.querySelector(".kushi-editor-text")).toBeNull();
  });
});
