import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { platform } from "../editor/view/index.ts";
import { addressOf, openCommandPalette, renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
  vi.restoreAllMocks();
});

const ready = () =>
  fakeVaultSource({
    start: {
      _tag: "Ready",
      vault: createMemoryVault({
        name: "筆記庫",
        files: { "想法.md": "# 想法\n", "寫作.md": "# 寫作\n" },
      }),
    },
  });

/** The box, open as the command palette or as the quick switcher. */
const box = () => page.getByRole("combobox");
const palette = () => page.getByRole("dialog", { name: "命令面板" });
const switcher = () => page.getByRole("dialog", { name: "快速切換" });
/** What the box lists, each row as its name and, for a command, its shortcut. */
const listed = () =>
  Array.from(document.querySelectorAll("dialog[open] [role=option]"), (option) =>
    [
      option.querySelector(".quick-switcher-name")?.textContent,
      option.querySelector(".quick-switcher-shortcut")?.textContent,
    ].filter((text) => text !== undefined),
  );
const listedNames = () => listed().map(([name]) => name);
/** The option chosen now, by its name. */
const chosen = () => {
  const id = box().element().getAttribute("aria-activedescendant");
  return id === null
    ? undefined
    : document.getElementById(id)?.querySelector(".quick-switcher-name")?.textContent;
};

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const sidebarButton = () => page.getByRole("button", { name: "側欄" });

const label = (apple: string, other: string) => (platform() === "apple" ? apple : other);

/**
 * Presses ⌘ or Ctrl with `key`, then types `text` into whatever has the focus
 * once the page has handled the key press, as a fast typist does: before
 * anything is painted, so before the box would show.
 */
const typeRightAfter = (key: string, text: string) => {
  const apple = platform() === "apple";
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", { key, metaKey: apple, ctrlKey: !apple, bubbles: true }),
  );
  queueMicrotask(() => document.execCommand("insertText", false, text));
};

/** Opens a note and puts the caret in its text. */
const inNote = async () => {
  const app = await renderApp("/n/想法.md", ready());
  await expect.poll(editorText).toBe("# 想法\n");
  editor().focus();
  return app;
};

describe("opening the command palette", () => {
  test("⌘P or Ctrl+P opens it from the editor, not the browser's print, the caret after >", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    await inNote();
    await openCommandPalette();
    await expect.element(box()).toHaveValue(">");
    const input = box().element();
    expect(input instanceof HTMLInputElement && input.selectionStart).toBe(1);
    expect(print).not.toHaveBeenCalled();
  });

  test.each([
    ["⌘P or Ctrl+P", "p", "命令面板", ">切"],
    ["⌘O or Ctrl+O", "o", "快速切換", "切"],
  ])(
    "what is typed right after %s, before the box shows, goes in the box",
    async (_, key, dialog, value) => {
      await inNote();
      typeRightAfter(key, "切");
      await expect.element(page.getByRole("dialog", { name: dialog })).toBeVisible();
      await expect.element(box()).toHaveValue(value);
      expect(editorText()).toBe("# 想法\n");
    },
  );

  test("with only >, lists every command that can run, in a fixed order, with its shortcut", async () => {
    await renderApp("/", ready());
    await openCommandPalette();
    await expect
      .poll(listed)
      .toEqual([
        ["開合側欄", label("⌘⇧\\", "Ctrl+Shift+\\")],
        ["快速切換…", label("⌘O", "Ctrl+O")],
        ["新增筆記"],
        ["新增任務", label("⌘⇧K", "Ctrl+Shift+K")],
        ["任務"],
        ["切換筆記庫…"],
        ["標記問題…"],
        ["深色"],
        ["版本"],
        ["列印…"],
      ]);
    expect(chosen()).toBe("開合側欄");
  });

  test("with a note open, lists the note's commands and then 列印…, last", async () => {
    await inNote();
    await openCommandPalette();
    await expect
      .poll(listedNames)
      .toEqual([
        "開合側欄",
        "快速切換…",
        "新增筆記",
        "新增任務",
        "任務",
        "切換筆記庫…",
        "標記問題…",
        "深色",
        "版本",
        "改名",
        "搬移到…",
        "列印…",
      ]);
  });

  test("⌘P or Ctrl+P while the box is open matches commands again, only > in it", async () => {
    await renderApp("/", ready());
    await openCommandPalette();
    await userEvent.keyboard("{Backspace}想法");
    await expect.element(switcher()).toBeVisible();
    await openCommandPalette();
    await expect.element(box()).toHaveValue(">");
  });

  test("⌘O or Ctrl+O while the box is open matches notes again, nothing in it", async () => {
    await renderApp("/", ready());
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(box()).toHaveFocus();
    await userEvent.keyboard(">列印");
    await expect.element(palette()).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(switcher()).toBeVisible();
    await expect.element(box()).toHaveValue("");
  });
});

describe("finding a command", () => {
  test("what is typed after > matches only the commands' names, part of a name will do", async () => {
    await renderApp("/", ready());
    await openCommandPalette();
    await userEvent.keyboard("側欄");
    await expect.poll(listedNames).toEqual(["開合側欄"]);
    await userEvent.keyboard("{Backspace}{Backspace}想法");
    await expect.poll(listedNames).toEqual([]);
    await expect.element(page.getByText("沒有相符的命令")).toBeVisible();
  });

  test("deleting the > goes back to matching notes", async () => {
    await renderApp("/", ready());
    await openCommandPalette();
    await userEvent.keyboard("{Backspace}想法");
    await expect.element(switcher()).toBeVisible();
    await expect.poll(listedNames).toEqual(["想法"]);
  });

  test("typing > in the quick switcher goes to matching commands", async () => {
    await renderApp("/", ready());
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(box()).toHaveFocus();
    await expect.element(switcher()).toBeVisible();
    await userEvent.keyboard(">列印");
    await expect.element(palette()).toBeVisible();
    await expect.poll(listedNames).toEqual(["列印…"]);
  });
});

describe("running a command", () => {
  test("↑↓ choose and Enter runs it, the palette closed and the focus back where it was", async () => {
    await inNote();
    await expect.element(sidebarButton()).toHaveAttribute("aria-expanded", "true");
    await openCommandPalette();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
    expect(chosen()).toBe("快速切換…");
    await userEvent.keyboard("{ArrowUp}{Enter}");
    await expect.poll(() => palette().query()).toBeNull();
    await expect.element(sidebarButton()).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(editor());
  });

  test("a click runs it too", async () => {
    await renderApp("/", ready());
    await openCommandPalette();
    await userEvent.click(page.getByRole("option", { name: /開合側欄/u }));
    await expect.poll(() => palette().query()).toBeNull();
    await expect.element(sidebarButton()).toHaveAttribute("aria-expanded", "false");
  });

  test("快速切換… opens the quick switcher, matching notes", async () => {
    await renderApp("/", ready());
    await openCommandPalette();
    await userEvent.keyboard("快速{Enter}");
    await expect.element(switcher()).toBeVisible();
    await expect.element(box()).toHaveValue("");
    await expect.element(box()).toHaveFocus();
  });

  test("列印… opens the browser's print", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    await inNote();
    await openCommandPalette();
    await userEvent.keyboard("列印{Enter}");
    await expect.poll(() => print.mock.calls.length).toBe(1);
    await expect.poll(() => palette().query()).toBeNull();
  });

  test.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's Enter (%s) does not run a command", async (_, composing) => {
    const { router } = await renderApp("/", ready());
    await openCommandPalette();
    await userEvent.keyboard("側欄");
    await expect.poll(listedNames).toEqual(["開合側欄"]);
    box()
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...composing }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(palette()).toBeVisible();
    await expect.element(sidebarButton()).toHaveAttribute("aria-expanded", "true");
    expect(addressOf(router)).toBe("/");
  });

  test("Esc closes it without running anything, the focus back where it was", async () => {
    await inNote();
    await openCommandPalette();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => palette().query()).toBeNull();
    expect(document.activeElement).toBe(editor());
    await expect.element(sidebarButton()).toHaveAttribute("aria-expanded", "true");
  });

  test("after Esc, it opens and closes again, the focus back each time", async () => {
    await inNote();
    for (const _ of [1, 2]) {
      await openCommandPalette();
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => palette().query()).toBeNull();
      expect(document.activeElement).toBe(editor());
    }
  });
});
