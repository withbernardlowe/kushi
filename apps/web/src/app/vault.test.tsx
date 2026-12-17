import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import type { ResumeOutcome } from "../adapters/vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import {
  createSampleVault,
  SAMPLE_NOTE,
  SAMPLE_NOTE_PATH,
} from "@kushi/core/core/vault/sample-vault.ts";
import { addressOf, renderApp } from "./testing.tsx";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

const noVault = (pick?: "sample") =>
  fakeVaultSource({
    start: { _tag: "NoVault" },
    ...(pick === "sample" && {
      pick: () => ({ _tag: "Opened", vault: createSampleVault() }),
    }),
  });
const sampleReady = (vault = createSampleVault()) =>
  fakeVaultSource({ start: { _tag: "Ready", vault } });

const sidebar = () => page.getByRole("complementary");
const tree = () => page.getByRole("navigation", { name: "目錄樹" });
/** A row of the file tree, by its name. */
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const rowNames = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>("[data-entry-path]"),
    (element) => element.dataset["entryPath"],
  );
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");

describe("before a vault is open", () => {
  test("the whole screen is one sentence and 開啟目錄, with no sidebar", async () => {
    await renderApp("/", noVault());
    await expect.element(page.getByText("選一個裝 Markdown 檔案的目錄當作筆記庫。")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "開啟目錄" })).toBeVisible();
    expect(sidebar().query()).toBeNull();
  });

  test("cancelling the folder picker leaves the screen as it was", async () => {
    await renderApp("/", noVault());
    await userEvent.click(page.getByRole("button", { name: "開啟目錄" }));
    await expect.element(page.getByRole("button", { name: "開啟目錄" })).toBeVisible();
    expect(sidebar().query()).toBeNull();
  });

  test("a browser that cannot open folders says so, and offers nothing to click", async () => {
    await renderApp("/", fakeVaultSource({ start: { _tag: "Unsupported" } }));
    await expect
      .element(page.getByText("這個瀏覽器不能開啟電腦上的目錄。請改用 Chrome 或 Edge。"))
      .toBeVisible();
    expect(page.getByRole("button", { name: "開啟目錄" }).query()).toBeNull();
    expect(sidebar().query()).toBeNull();
  });
});

describe("coming back to the vault opened last time", () => {
  const needsPermission = (resume?: () => ResumeOutcome) =>
    fakeVaultSource({
      start: { _tag: "NeedsPermission", name: "我的筆記" },
      pick: () => ({
        _tag: "Opened",
        vault: createMemoryVault({ name: "別的", files: { "別的.md": "" } }),
      }),
      ...(resume !== undefined && { resume }),
    });
  const continueButton = () => page.getByRole("button", { name: "繼續使用「我的筆記」" });

  test("still allowed, it shows the file tree straight away and opens the note in the address", async () => {
    await renderApp("/n/日記/2026-12-10.md", sampleReady());
    await expect.element(tree()).toBeVisible();
    await expect.poll(editorText).toBe("# 2026-12-10\n\n今天把側欄做出來了。\n");
  });

  test("needing the browser's permission again, the whole screen asks to continue", async () => {
    await renderApp("/", needsPermission());
    await expect
      .element(page.getByText("要繼續讀寫「我的筆記」，需要瀏覽器的許可。"))
      .toBeVisible();
    await expect.element(continueButton()).toBeVisible();
    await expect.element(page.getByRole("button", { name: "開啟其他目錄" })).toBeVisible();
    expect(sidebar().query()).toBeNull();
  });

  test("continuing and being allowed opens the vault, at the address it was opened at", async () => {
    const { router } = await renderApp(
      "/n/日記/2026-12-10.md",
      needsPermission(() => ({ _tag: "Resumed", vault: createSampleVault() })),
    );
    await userEvent.click(continueButton());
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
    await userEvent.click(continueButton());
    await expect.poll(() => asked).toBe(1);
    await expect.element(continueButton()).toBeVisible();
    await userEvent.click(continueButton());
    await expect.poll(() => asked).toBe(2);
    expect(sidebar().query()).toBeNull();
  });

  test("a folder gone by the time permission is given goes back to 開啟目錄", async () => {
    await renderApp(
      "/",
      needsPermission(() => ({ _tag: "Gone" })),
    );
    await userEvent.click(continueButton());
    await expect.element(page.getByRole("button", { name: "開啟目錄" })).toBeVisible();
    expect(continueButton().query()).toBeNull();
  });

  test("開啟其他目錄 opens the folder picked instead", async () => {
    await renderApp("/", needsPermission());
    await userEvent.click(page.getByRole("button", { name: "開啟其他目錄" }));
    await expect.element(tree()).toBeVisible();
    await expect.element(row("別的.md")).toBeVisible();
  });

  test("cancelling the picker from 開啟其他目錄 leaves the screen as it was", async () => {
    await renderApp("/", fakeVaultSource({ start: { _tag: "NeedsPermission", name: "我的筆記" } }));
    await userEvent.click(page.getByRole("button", { name: "開啟其他目錄" }));
    await expect.element(continueButton()).toBeVisible();
    expect(sidebar().query()).toBeNull();
  });
});

describe("opening a vault", () => {
  test("shows the sidebar with the file tree, and asks to pick a note", async () => {
    await renderApp("/", noVault("sample"));
    await userEvent.click(page.getByRole("button", { name: "開啟目錄" }));
    await expect.element(tree()).toBeVisible();
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();
    expect(page.getByRole("button", { name: "開啟目錄" }).query()).toBeNull();
  });

  test("keeps the address it was opened at, so a note in it opens", async () => {
    const { router } = await renderApp("/n/日記/2026-12-10.md", noVault("sample"));
    await userEvent.click(page.getByRole("button", { name: "開啟目錄" }));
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

  /** Tabs past the top bar's ☰ and ⋯ into the tree. */
  const tabIntoTree = async () => {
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
    await userEvent.click(row("b.md"));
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
    await expect.element(row("2026-12-11.md")).toHaveAttribute("aria-current", "page");
    await tabIntoTree();
    expect(focused()).toBe("日記/2026-12-11.md");
  });

  test("tells a screen reader each row's level and whether a folder is open", async () => {
    await renderApp("/n/專案/Kushi/設計.md", sampleReady());
    await expect.element(row("設計.md")).toHaveAttribute("aria-level", "3");
    await expect.element(row("Kushi")).toHaveAttribute("aria-level", "2");
    await expect.element(row("專案")).toHaveAttribute("aria-level", "1");
    await expect.element(row("專案")).toHaveAttribute("aria-expanded", "true");
    await expect.element(row("讀書會")).toHaveAttribute("aria-expanded", "false");
    expect(row("設計.md").element().hasAttribute("aria-expanded")).toBe(false);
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

  test("names keep their extension, in a fainter ink", async () => {
    await renderApp("/", sampleReady());
    const readme = row("README.md").element();
    const extension = readme.querySelector(".file-tree-ext");
    expect(extension?.textContent).toBe(".md");
    expect(extension && getComputedStyle(extension).color).toBe(token("--ink-faint"));
    expect(getComputedStyle(readme).color).toBe(token("--ink-muted"));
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
    const long = row(name).element();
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
    await expect.element(row("設計.md")).toHaveAttribute("aria-current", "page");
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
    await userEvent.click(row(SAMPLE_NOTE_PATH));
    await expect.poll(editorText).toBe(SAMPLE_NOTE);
    expect(addressOf(router)).toBe(`/n/${SAMPLE_NOTE_PATH}`);
    await expect.element(row(SAMPLE_NOTE_PATH)).toHaveAttribute("aria-current", "page");
    expect(page.getByText("從左邊選一篇筆記。").query()).toBeNull();
  });

  test("going back opens the note before", async () => {
    const { router } = await renderApp("/", sampleReady());
    await userEvent.click(row("README.md"));
    await expect.poll(editorText).toBe("# 我的筆記\n");
    await userEvent.click(row("日記"));
    await userEvent.click(row("2026-12-11.md"));
    await expect.poll(editorText).toBe("# 2026-12-11\n");
    await expect.element(row("README.md")).not.toHaveAttribute("aria-current");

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
    expect(document.querySelector("[contenteditable]")).toBeNull();
  });
});
