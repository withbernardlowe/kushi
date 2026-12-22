import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: Vault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

/** A wait that holds the first call until `release`; later calls go through. */
const heldOnce = () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held: () => gate, release: () => release() };
};

const notes = () =>
  createMemoryVault({
    name: "筆記庫",
    files: {
      "想法.md": "# 想法\n",
      "寫作.md": "# 寫作\n",
      "附件/咖啡豆.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    },
  });

/** A row of the file tree, by its name. */
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
/** The box a row turns into while it is renamed. */
const nameBox = () => page.getByRole("textbox", { name: "新的名稱" });
/** The path of the focused row of the file tree. */
const focusedRow = () => {
  const element = document.activeElement;
  return element instanceof HTMLElement ? element.dataset["entryPath"] : undefined;
};
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const breadcrumb = () => document.querySelector(".breadcrumb")?.textContent;
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");
/** Starts renaming the row named `name` from its menu (右鍵選單). */
const renameFromMenu = async (name: string) => {
  // Forced: a file that is not a note is aria-disabled, which Playwright takes for not clickable.
  await userEvent.click(row(name), { button: "right", force: true });
  await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
};

describe("renaming a file in the file tree", () => {
  test("F2 on a note turns its row into a box holding its name, the part before the extension selected", async () => {
    await renderApp("/", ready(notes()));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}");
    await expect.element(nameBox()).toHaveValue("想法.md");
    await expect.element(nameBox()).toHaveFocus();
    const box = nameBox().element();
    expect(box instanceof HTMLInputElement && [box.selectionStart, box.selectionEnd]).toEqual([
      0, 2,
    ]);
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's Enter (%s) picks a candidate and does not rename", async (_, composing) => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感");
    nameBox()
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...composing }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(nameBox()).toBeVisible();
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
  });

  test("Enter renames the note, and the tree lists it under its new name", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}");
    await userEvent.keyboard("靈感{Enter}");
    await expect.element(row("靈感.md")).toBeVisible();
    expect(row("想法.md").query()).toBeNull();
    expect(vault.textOf("靈感.md")).toBe("# 想法\n");
    expect(vault.textOf("想法.md")).toBeUndefined();
  });

  test("renames a file that is not a note from its menu, the part before the extension selected", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("附件"));
    await renameFromMenu("咖啡豆.png");
    await expect.element(nameBox()).toHaveValue("咖啡豆.png");
    const box = nameBox().element();
    expect(box instanceof HTMLInputElement && [box.selectionStart, box.selectionEnd]).toEqual([
      0, 3,
    ]);
    await userEvent.keyboard("咖啡杯{Enter}");
    await expect.element(row("咖啡杯.png")).toBeVisible();
    expect(vault.sizeOf("附件/咖啡杯.png")).toBe(4);
    expect(vault.versionOf("附件/咖啡豆.png")).toBeUndefined();
  });

  test("F2 on a file that is not a note renames it too", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("附件"));
    await userEvent.keyboard("{ArrowDown}");
    expect(focusedRow()).toBe("附件/咖啡豆.png");
    await userEvent.keyboard("{F2}");
    await userEvent.keyboard("{Control>}a{/Control}封面.png{Enter}");
    await expect.element(row("封面.png")).toBeVisible();
    expect(vault.versionOf("附件/封面.png")).toBeDefined();
  });

  test("the menu closes on Esc and gives focus back to the row", async () => {
    await renderApp("/", ready(notes()));
    await userEvent.click(row("寫作.md"), { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: /改名/ })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => page.getByRole("menu").query()).toBeNull();
    expect(focusedRow()).toBe("寫作.md");
  });

  test("after renaming from the keyboard, focus is on the row under its new name", async () => {
    await renderApp("/", ready(notes()));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(focusedRow).toBe("靈感.md");
  });

  test("focus moved to the editor before the renamed row shows stays there, so typing goes on in the note", async () => {
    const vault = notes();
    const move = heldOnce();
    const slow: Vault = {
      ...vault,
      moveFile: async (...args) => {
        await move.held();
        return vault.moveFile(...args);
      },
    };
    await renderApp("/n/寫作.md", ready(slow));
    await expect.poll(editorText).toBe("# 寫作\n");
    await renameFromMenu("想法.md");
    await userEvent.keyboard("靈感{Enter}");
    await userEvent.click(editor());
    move.release();
    await expect.element(row("靈感.md")).toBeVisible();
    await userEvent.keyboard("{Control>}{End}{/Control}字");
    await expect.poll(editorText).toBe("# 寫作\n字");
  });

  test("Esc leaves the name as it was, and focus on the row", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Escape}");
    await expect.element(row("想法.md")).toBeVisible();
    expect(nameBox().query()).toBeNull();
    expect(focusedRow()).toBe("想法.md");
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
    expect(vault.textOf("靈感.md")).toBeUndefined();
  });

  test("leaving the box renames, as Enter does", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感");
    await userEvent.click(row("寫作.md"));
    await expect.element(row("靈感.md")).toBeVisible();
    expect(vault.textOf("靈感.md")).toBe("# 想法\n");
  });

  test("Enter with the name unchanged leaves the file as it was", async () => {
    const vault = notes();
    const version = vault.versionOf("想法.md");
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}{Enter}");
    await expect.element(row("想法.md")).toBeVisible();
    expect(vault.versionOf("想法.md")).toEqual(version);
  });
});

describe("a name the rename box cannot take", () => {
  test.each([
    ["blank", "   ", "名稱不能是空白。"],
    ["with a /", "日記/想法.md", "名稱不能有「/」或「\\」。"],
    ["starting with .", ".想法.md", "名稱不能以「.」開頭。"],
    ["taken in the same folder", "寫作.md", "這個目錄裡已經有「寫作.md」。"],
    ["taken, letters in another case", "README.MD", "這個目錄裡已經有「readme.md」。"],
  ])("%s is said under the box, and Enter does nothing", async (_, name, said) => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "想法.md": "# 想法\n", "寫作.md": "", "readme.md": "" },
    });
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}");
    await userEvent.fill(nameBox(), name);
    await expect.element(page.getByText(said)).toBeVisible();
    await expect.element(nameBox()).toHaveAttribute("aria-invalid", "true");
    await expect.element(nameBox()).toHaveAccessibleDescription(said);
    await userEvent.keyboard("{Enter}");
    await expect.element(nameBox()).toBeVisible();
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
  });

  test("leaving the box with a name it cannot take leaves the name as it was", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}");
    await userEvent.fill(nameBox(), "寫作.md");
    await userEvent.click(row("寫作.md"));
    await expect.element(row("想法.md")).toBeVisible();
    expect(nameBox().query()).toBeNull();
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
  });

  test("a name taken in another folder is fine", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("附件"));
    await renameFromMenu("咖啡豆.png");
    await userEvent.fill(nameBox(), "想法.md");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => vault.versionOf("附件/想法.md")).toBeDefined();
  });
});

describe("renaming the open note", () => {
  test("moves the address and the breadcrumb to its new path, the editor still showing it", async () => {
    const { router } = await renderApp("/n/想法.md", ready(notes()));
    await expect.poll(editorText).toBe("# 想法\n");
    await renameFromMenu("想法.md");
    await userEvent.keyboard("靈感{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/靈感.md");
    await expect.poll(breadcrumb).toBe("靈感.md");
    await expect.poll(editorText).toBe("# 想法\n");
    await expect.element(row("靈感.md")).toHaveAttribute("aria-current", "page");
  });

  test("writes what was typed before to the old path first, so nothing is lost", async () => {
    const vault = notes();
    const clock = createManualClock();
    await renderApp("/n/想法.md", ready(vault), { clock });
    await expect.poll(editorText).toBe("# 想法\n");
    editor().focus();
    await userEvent.keyboard("{Control>}{End}{/Control}還沒存的字");
    await renameFromMenu("想法.md");
    await userEvent.keyboard("靈感{Enter}");
    await expect.poll(() => vault.textOf("靈感.md")).toBe("# 想法\n還沒存的字");
    expect(vault.textOf("想法.md")).toBeUndefined();
  });

  test("saves what is typed afterwards to the new path", async () => {
    const vault = notes();
    const clock = createManualClock();
    const { router } = await renderApp("/n/想法.md", ready(vault), { clock });
    await expect.poll(editorText).toBe("# 想法\n");
    await renameFromMenu("想法.md");
    await userEvent.keyboard("靈感{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/靈感.md");
    await expect.poll(editorText).toBe("# 想法\n");
    editor().focus();
    await userEvent.keyboard("{Control>}{End}{/Control}新的字");
    clock.advance(2000);
    await expect.poll(() => vault.textOf("靈感.md")).toBe("# 想法\n新的字");
    expect(vault.textOf("想法.md")).toBeUndefined();
    expect(noticeText()).toBe("");
  });
});

describe("after renaming", () => {
  test("link suggestions list the new name, not the old one", async () => {
    await renderApp("/n/寫作.md", ready(notes()));
    await expect.poll(editorText).toBe("# 寫作\n");
    await renameFromMenu("想法.md");
    await userEvent.keyboard("靈感{Enter}");
    await expect.element(row("靈感.md")).toBeVisible();
    editor().focus();
    await userEvent.keyboard("{Control>}{End}{/Control}[[[[");
    const suggested = () =>
      Array.from(
        document.querySelectorAll(".kushi-link-suggestions:popover-open [role=option]"),
        (option) => option.textContent,
      );
    await expect.poll(suggested).toContain("靈感");
    expect(suggested()).not.toContain("想法");
  });

  test("a file changed outside just before the move is moved at its new version", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    vault.changeBeforeNextWrite("想法.md", "# 在 Obsidian 改過\n");
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.element(row("靈感.md")).toBeVisible();
    expect(vault.textOf("靈感.md")).toBe("# 在 Obsidian 改過\n");
    await expect.poll(noticeText).toBe("沒有需要更新的連結。");
  });

  test("a move that fails says so, and leaves the file where it was", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    vault.failWrites(true);
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(noticeText).toContain("「想法」沒有改名。");
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
    await expect.element(row("想法.md")).toBeVisible();
  });

  test("a name taken meanwhile outside Kushi says so, and writes over nothing", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}");
    vault.writeOutside("靈感.md", "從 Obsidian 來的");
    await userEvent.keyboard("靈感{Enter}");
    await expect.poll(noticeText).toContain("已經有「靈感」，「想法」沒有改名。");
    expect(vault.textOf("靈感.md")).toBe("從 Obsidian 來的");
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
  });
});
