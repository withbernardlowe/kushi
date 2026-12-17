import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { createSampleVault, SAMPLE_NOTE_PATH } from "@kushi/core/core/vault/sample-vault.ts";
import { mouse } from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const sampleReady = () => fakeVaultSource({ start: { _tag: "Ready", vault: createSampleVault() } });

const menuButton = () => page.getByRole("button", { name: "側欄" });
const tree = () => page.getByRole("navigation", { name: "目錄樹" });
/** The editor, once the note has been read from the vault. */
const editorOnPage = async (): Promise<HTMLElement> => {
  await expect.poll(() => document.querySelector("[contenteditable]")).not.toBeNull();
  return document.querySelector<HTMLElement>("[contenteditable]") ?? panic("no editor");
};
const sidebarShown = () => document.querySelector<HTMLElement>(".sidebar")?.hidden === false;

describe("the sidebar", () => {
  test("is open the first time, and ☰ closes and opens it", async () => {
    await renderApp("/", sampleReady());
    await expect.element(tree()).toBeVisible();
    await expect.element(menuButton()).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(menuButton());
    await expect.poll(sidebarShown).toBe(false);
    await expect.element(menuButton()).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(menuButton());
    await expect.poll(sidebarShown).toBe(true);
  });

  test("stays as it was left when the app is rendered again", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(menuButton());
    await expect.poll(sidebarShown).toBe(false);
    unmountApps();

    await renderApp("/", sampleReady());
    await expect.element(menuButton()).toHaveAttribute("aria-expanded", "false");
    expect(sidebarShown()).toBe(false);
  });
});

describe("the sidebar shortcut", () => {
  test("Ctrl+Shift+\\ closes and opens the sidebar, from the editor too", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    const editor = await editorOnPage();
    editor.focus();
    await userEvent.keyboard("{Control>}{Shift>}\\{/Shift}{/Control}");
    await expect.poll(sidebarShown).toBe(false);
    await userEvent.keyboard("{Control>}{Shift>}\\{/Shift}{/Control}");
    await expect.poll(sidebarShown).toBe(true);
    expect(document.activeElement).toBe(editor);
  });

  // Ctrl+\ and ⌘\ are 1Password's fill shortcut (docs/keyboard-shortcuts.md).
  test("leaves Ctrl+\\ alone", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    const editor = await editorOnPage();
    editor.focus();
    await userEvent.keyboard("{Control>}\\{/Control}");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sidebarShown()).toBe(true);
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("does nothing while an IME is composing (%s)", async (_, composing) => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    const editor = await editorOnPage();
    editor.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "|",
        code: "Backslash",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        ...composing,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sidebarShown()).toBe(true);
  });
});

describe("the breadcrumb", () => {
  const breadcrumb = () => document.querySelector(".breadcrumb")?.textContent;

  test("shows the vault's name before a note is picked", async () => {
    await renderApp("/", sampleReady());
    await expect.poll(breadcrumb).toBe("我的筆記");
  });

  test("shows the note's folders and file name, none of them links", async () => {
    await renderApp("/n/專案/Kushi/設計.md", sampleReady());
    await expect.poll(breadcrumb).toBe("專案 / Kushi / 設計.md");
    expect(document.querySelectorAll(".breadcrumb a, .breadcrumb button")).toHaveLength(0);
  });

  test("follows the note opened from the file tree", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(page.getByRole("treeitem", { name: "README.md" }));
    await expect.poll(breadcrumb).toBe("README.md");
  });
});

describe("the ⋯ menu", () => {
  const more = () => page.getByRole("button", { name: "更多" });
  const openOther = () => page.getByRole("menuitem", { name: "開啟其他目錄" });
  const otherVault = () =>
    createMemoryVault({ name: "工作", files: { "會議記錄.md": "# 會議記錄\n" } });

  test("開啟其他目錄 swaps the vault, back at / with no note picked", async () => {
    const source = fakeVaultSource({
      start: { _tag: "Ready", vault: createSampleVault() },
      pick: () => ({ _tag: "Opened", vault: otherVault() }),
    });
    const { router } = await renderApp(`/n/${SAMPLE_NOTE_PATH}`, source);
    await editorOnPage();

    await userEvent.click(more());
    await userEvent.click(openOther());

    await expect.element(page.getByRole("treeitem", { name: "會議記錄.md" })).toBeVisible();
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();
    expect(addressOf(router)).toBe("/");
    expect(document.querySelector(".breadcrumb")?.textContent).toBe("工作");
    expect(page.getByRole("treeitem", { name: SAMPLE_NOTE_PATH }).query()).toBeNull();
    expect(openOther().query()).toBeNull();
  });

  test("開啟其他目錄 writes the open note's changes before the vault changes", async () => {
    const first = createMemoryVault({ name: "日記本", files: { "a.md": "# 甲\n" } });
    const source = fakeVaultSource({
      start: { _tag: "Ready", vault: first },
      pick: () => ({ _tag: "Opened", vault: otherVault() }),
    });
    // Time stands still, so only the switch can write the change.
    await renderApp("/n/a.md", source, { clock: createManualClock() });
    const editor = await editorOnPage();
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(() => editor.textContent).toContain("新甲");
    expect(first.textOf("a.md")).toBe("# 甲\n");

    // Typing faded the top bar out; moving the mouse brings it back.
    await mouse.move(200, 25);
    await mouse.move(210, 15);
    await userEvent.click(more());
    await userEvent.click(openOther());

    await expect.element(page.getByRole("treeitem", { name: "會議記錄.md" })).toBeVisible();
    expect(first.textOf("a.md")).toBe("# 新甲\n");
  });

  test("開啟其他目錄 stays in the vault, the change and its notice kept, when the change cannot be written", async () => {
    const first = createMemoryVault({ name: "日記本", files: { "a.md": "# 甲\n" } });
    const source = fakeVaultSource({
      start: { _tag: "Ready", vault: first },
      pick: () => ({ _tag: "Opened", vault: otherVault() }),
    });
    const { router } = await renderApp("/n/a.md", source, { clock: createManualClock() });
    const editor = await editorOnPage();
    first.failWrites(true);
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(() => editor.textContent).toContain("新甲");

    await mouse.move(200, 25);
    await mouse.move(210, 15);
    await userEvent.click(more());
    await userEvent.click(openOther());

    await expect
      .poll(() => document.querySelector(".notice")?.textContent)
      .toBe("「a」沒有存進去。再試一次");
    expect(page.getByRole("treeitem", { name: "會議記錄.md" }).query()).toBeNull();
    expect(addressOf(router)).toBe("/n/a.md");
    expect(document.querySelector("[contenteditable]")?.textContent).toContain("新甲");

    first.failWrites(false);
    await userEvent.click(page.getByRole("button", { name: "再試一次" }));
    await expect.poll(() => first.textOf("a.md")).toBe("# 新甲\n");
  });

  test("cancelling the folder picker keeps the vault and the note", async () => {
    const { router } = await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    await editorOnPage();
    await userEvent.click(more());
    await userEvent.click(openOther());
    await expect.poll(() => openOther().query()).toBeNull();
    expect(addressOf(router)).toBe(`/n/${SAMPLE_NOTE_PATH}`);
    expect(document.querySelector(".breadcrumb")?.textContent).toBe(SAMPLE_NOTE_PATH);
  });

  test("opens from the keyboard onto its first item, and Esc closes it", async () => {
    await renderApp("/", sampleReady());
    document.querySelector<HTMLElement>('button[aria-label="更多"]')?.focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menuitem", { name: /快速切換…/ })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => openOther().query()).toBeNull();
    await expect.element(more()).toHaveFocus();
  });
});

describe("immersion", () => {
  const topBar = () => document.querySelector<HTMLElement>(".top-bar") ?? panic("no top bar");
  const opacityOf = (element: HTMLElement) => () => getComputedStyle(element).opacity;

  /** Types a character at the end of the note's first line. */
  const typeInNote = async () => {
    const editor = await editorOnPage();
    await userEvent.click(editor.querySelector(".kushi-line") ?? panic("no line"));
    await userEvent.keyboard("字");
  };

  /** What a click at the middle of ☰ would land on. */
  const underMenuButton = () => {
    const box = (
      document.querySelector(".top-bar button") ?? panic("no ☰")
    ).getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  };

  test.each([
    ["over the text", { x: 200, y: 300 }],
    ["onto the faded top bar", { x: 200, y: 15 }],
  ])(
    "with the sidebar closed, typing fades the top bar out, and moving the mouse %s brings it back",
    async (_, to) => {
      await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
      await userEvent.click(menuButton());
      await expect.poll(sidebarShown).toBe(false);

      await typeInNote();
      await expect.poll(opacityOf(topBar())).toBe("0");
      // Faded out, it cannot be clicked.
      expect(topBar().contains(underMenuButton())).toBe(false);
      expect(getComputedStyle(topBar()).transitionDuration).toBe("0.3s");

      await mouse.move(to.x, to.y + 10);
      await mouse.move(to.x + 10, to.y);
      await expect.poll(opacityOf(topBar())).toBe("1");
      expect(topBar().contains(underMenuButton())).toBe(true);
      expect(getComputedStyle(topBar()).transitionDuration).toBe("0.15s");
    },
  );

  test("tabbing into the faded top bar brings it back", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    await typeInNote();
    await expect.poll(opacityOf(topBar())).toBe("0");
    document.querySelector<HTMLElement>(".top-bar button")?.focus();
    await expect.poll(opacityOf(topBar())).toBe("1");
  });

  test("with the sidebar open, typing fades only the top bar", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    await typeInNote();
    await expect.poll(opacityOf(topBar())).toBe("0");
    const sidebar = document.querySelector<HTMLElement>(".sidebar") ?? panic("no sidebar");
    expect(sidebarShown()).toBe(true);
    expect(getComputedStyle(sidebar).opacity).toBe("1");
  });

  test("the text column is centred in the space beside the sidebar, open or closed", async () => {
    await page.viewport(1280, 800);
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    const editor = await editorOnPage();
    const main = document.querySelector<HTMLElement>(".app-main") ?? panic("no main area");
    const centre = (box: DOMRect) => box.left + box.width / 2;

    expect(main.getBoundingClientRect().left).toBeCloseTo(240, 0);
    expect(centre(editor.getBoundingClientRect())).toBeCloseTo((240 + 1280) / 2, 0);

    await userEvent.click(menuButton());
    await expect.poll(sidebarShown).toBe(false);
    expect(centre(editor.getBoundingClientRect())).toBeCloseTo(1280 / 2, 0);
  });
});
