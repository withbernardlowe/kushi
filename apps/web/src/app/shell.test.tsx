import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { createSampleVault, SAMPLE_NOTE_PATH } from "@kushi/core/core/vault/sample-vault.ts";
import { mouse } from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  addressOf,
  chooseInVaultMenu,
  renderApp,
  showFileTreeIn,
  textsOf,
  unmountApps,
} from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("我的筆記", "日記本"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const sampleReady = () => fakeVaultSource({ start: { _tag: "Ready", vault: createSampleVault() } });

const menuButton = () => page.getByRole("button", { name: "側欄" });
const tree = () => page.getByRole("navigation", { name: "目錄樹" });
/** The editor, once the note has been read from the vault. */
const editorOnPage = async (): Promise<HTMLElement> => {
  await expect.poll(() => document.querySelector(".kushi-editor-text")).not.toBeNull();
  return document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor");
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

describe("the sidebar beside the top bar", () => {
  const boxOf = (element: Element) => element.getBoundingClientRect();
  const topBar = () => boxOf(page.getByRole("banner").element());

  test("is as high as the window, the top bar only over the main area; closed, over all of it", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    await editorOnPage();
    const sidebar = boxOf(page.getByRole("complementary").element());
    expect([sidebar.top, sidebar.bottom]).toEqual([0, innerHeight]);
    expect([topBar().left, topBar().right]).toEqual([sidebar.right, 1280]);

    await userEvent.click(menuButton());
    await expect.poll(sidebarShown).toBe(false);
    expect([topBar().left, topBar().right]).toEqual([0, 1280]);
  });

  test("stays at the top of the window while the page scrolls, and ☰ with it", async () => {
    const vault = createMemoryVault({ name: "日記本", files: { "長.md": "一行\n".repeat(200) } });
    await renderApp("/n/長.md", fakeVaultSource({ start: { _tag: "Ready", vault } }));
    await editorOnPage();
    const button = boxOf(menuButton().element());
    scrollTo(0, 1500);
    expect(scrollY).toBe(1500);
    expect(boxOf(page.getByRole("complementary").element()).top).toBe(0);
    expect(boxOf(menuButton().element())).toEqual(button);
  });

  test("☰ is on the vault name's row, and stays where it is, under the same pointer, open or closed", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    await editorOnPage();
    const open = boxOf(menuButton().element());
    const name = boxOf(page.getByRole("button", { name: "我的筆記", exact: true }).element());
    expect(name.left).toBeGreaterThanOrEqual(open.right);
    expect(name.top + name.height / 2).toBeCloseTo(open.top + open.height / 2, 0);

    const middle = [open.left + open.width / 2, open.top + open.height / 2] as const;
    await mouse.click(...middle);
    await expect.poll(sidebarShown).toBe(false);
    expect(boxOf(menuButton().element())).toEqual(open);
    // Nor is the breadcrumb under it.
    const crumb = document.querySelector(".breadcrumb") ?? panic("no breadcrumb");
    expect(boxOf(crumb).left).toBeGreaterThanOrEqual(open.right);
    await mouse.click(...middle);
    await expect.poll(sidebarShown).toBe(true);
  });

  test("☰ is the first Tab stop, open and closed", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    await editorOnPage();
    const first = () => document.querySelector("button, a, [tabindex]");
    expect(first()).toBe(menuButton().element());
    await userEvent.click(menuButton());
    await expect.poll(sidebarShown).toBe(false);
    expect(first()).toBe(menuButton().element());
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
    expect(textsOf(".breadcrumb button")).toEqual([]);
  });

  test("shows the note's folders, each a button, and its name, which is not", async () => {
    await renderApp("/n/專案/Kushi/設計.md", sampleReady());
    await expect.poll(breadcrumb).toBe("專案 / Kushi / 設計");
    expect(textsOf(".breadcrumb a, .breadcrumb button")).toEqual(["專案", "Kushi"]);
  });

  test("follows the note opened from the file tree", async () => {
    await renderApp("/", sampleReady());
    await userEvent.click(page.getByRole("treeitem", { name: "README.md" }));
    await expect.poll(breadcrumb).toBe("README");
  });
});

describe("the vault menu", () => {
  test("切換筆記庫… stays in the vault, the change and its notice kept, when the change cannot be written", async () => {
    const first = createMemoryVault({ name: "日記本", files: { "a.md": "# 甲\n" } });
    const source = fakeVaultSource({ start: { _tag: "Ready", vault: first } });
    const { router } = await renderApp("/n/a.md", source, { clock: createManualClock() });
    const editor = await editorOnPage();
    first.failWrites(true);
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(() => editor.textContent).toContain("新甲");

    await chooseInVaultMenu("切換筆記庫…");

    await expect
      .poll(() => document.querySelector(".notice")?.textContent)
      .toBe("「a」沒有存進去。再試一次");
    expect(page.getByRole("button", { name: "開啟電腦上的目錄" }).query()).toBeNull();
    expect(addressOf(router)).toBe("/n/a.md");
    expect(document.querySelector(".kushi-editor-text")?.textContent).toContain("新甲");

    first.failWrites(false);
    await userEvent.click(page.getByRole("button", { name: "再試一次" }));
    await expect.poll(() => first.textOf("a.md")).toBe("# 新甲\n");
  });
});

describe("immersion", () => {
  const topBar = () => document.querySelector<HTMLElement>(".top-bar") ?? panic("no top bar");
  const opacityOf = (element: Element) => () => getComputedStyle(element).opacity;

  /** Types a character at the end of the note's first line. */
  const typeInNote = async () => {
    const editor = await editorOnPage();
    await userEvent.click(editor.querySelector(".kushi-line") ?? panic("no line"));
    await userEvent.keyboard("字");
  };

  /** What a click at the middle of ☰ would land on. */
  const underMenuButton = () => {
    const box = menuButton().element().getBoundingClientRect();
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
      // ☰ goes with it. Faded out, it cannot be clicked.
      await expect.poll(opacityOf(menuButton().element())).toBe("0");
      expect(menuButton().element().contains(underMenuButton())).toBe(false);
      expect(getComputedStyle(topBar()).transitionDuration).toBe("0.3s");

      await mouse.move(to.x, to.y + 10);
      await mouse.move(to.x + 10, to.y);
      await expect.poll(opacityOf(topBar())).toBe("1");
      await expect.poll(opacityOf(menuButton().element())).toBe("1");
      expect(menuButton().element().contains(underMenuButton())).toBe(true);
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

  test("focusing the faded ☰ brings it back with the top bar", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    await userEvent.click(menuButton());
    await typeInNote();
    await expect.poll(opacityOf(menuButton().element())).toBe("0");
    menuButton().element().focus();
    await expect.poll(opacityOf(menuButton().element())).toBe("1");
    await expect.poll(opacityOf(topBar())).toBe("1");
  });

  test("with the sidebar open, typing fades only the top bar, ☰ staying with the sidebar", async () => {
    await renderApp(`/n/${SAMPLE_NOTE_PATH}`, sampleReady());
    await typeInNote();
    await expect.poll(opacityOf(topBar())).toBe("0");
    const sidebar = document.querySelector<HTMLElement>(".sidebar") ?? panic("no sidebar");
    expect(sidebarShown()).toBe(true);
    expect(getComputedStyle(sidebar).opacity).toBe("1");
    expect(opacityOf(menuButton().element())()).toBe("1");
    expect(menuButton().element().contains(underMenuButton())).toBe(true);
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
