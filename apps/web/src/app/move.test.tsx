import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const notes = () =>
  createMemoryVault({
    name: "筆記庫",
    files: {
      "想法.md": "# 想法\n",
      "日記/2026-12-10.md": "# 散步\n",
      "日記/旅行/京都.md": "# 京都\n",
      "附件/咖啡豆.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    },
    folders: ["封存"],
  });

/** A row of the file tree, by its name. */
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
/** The dialog choosing where to move a file. */
const moveDialog = () => page.getByRole("dialog");
/** The box filtering the folders listed in the dialog. */
const filterBox = () => moveDialog().getByRole("combobox");
/** The folders the dialog lists, as it shows them. */
const listedFolders = () =>
  Array.from(
    document.querySelectorAll("dialog[open] [role=option]"),
    (option) => option.querySelector(".move-dialog-folder")?.textContent,
  );

/** The path of the focused row of the file tree. */
const focusedRow = () => {
  const element = document.activeElement;
  return element instanceof HTMLElement ? element.dataset["entryPath"] : undefined;
};
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");
const breadcrumb = () => document.querySelector(".breadcrumb")?.textContent;

/** Opens the dialog to move the row named `name`, from its menu (右鍵選單). */
const moveFromMenu = async (name: string) => {
  // Forced: a file that is not a note is aria-disabled, which Playwright takes for not clickable.
  await userEvent.click(row(name), { button: "right", force: true });
  await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
  await expect.element(filterBox()).toHaveFocus();
};

describe("moving a file to another folder", () => {
  test("a note moves to the folder typed and chosen with Enter", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(() => vault.textOf("封存/想法.md")).toBe("# 想法\n");
    expect(vault.textOf("想法.md")).toBeUndefined();
    expect(moveDialog().query()).toBeNull();
  });

  test("a file that is not a note moves too, its bytes as they were", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("附件"));
    await moveFromMenu("咖啡豆.png");
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(() => vault.sizeOf("封存/咖啡豆.png")).toBe(4);
    expect(vault.versionOf("附件/咖啡豆.png")).toBeUndefined();
  });

  test("lists every folder, the root first, and typing filters them, letters in any case", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "想法.md": "", "Daily/2026.md": "", "Daily/Trips/kyoto.md": "" },
      folders: ["封存"],
    });
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    // In the tree's order: 封存 sorts before Daily.
    expect(listedFolders()).toEqual(["/", "封存", "Daily", "Daily/Trips"]);
    await userEvent.keyboard("trip");
    expect(listedFolders()).toEqual(["Daily/Trips"]);
    await userEvent.keyboard("{Control>}a{/Control}沒有這個");
    expect(listedFolders()).toEqual([]);
    await expect.element(moveDialog().getByText("沒有相符的目錄")).toBeVisible();
  });

  test("↑ and ↓ go through the folders listed, and Enter moves to the one chosen", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await userEvent.keyboard("日記");
    expect(listedFolders()).toEqual(["日記", "日記/旅行"]);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}{ArrowDown}{Enter}");
    await expect.poll(() => vault.textOf("日記/旅行/想法.md")).toBe("# 想法\n");
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's Enter (%s) picks a candidate and does not move", async (_, composing) => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await userEvent.keyboard("封存");
    filterBox()
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...composing }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(moveDialog()).toBeVisible();
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
  });

  test("a click on a folder moves there", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await userEvent.click(moveDialog().getByRole("option", { name: "封存" }));
    await expect.poll(() => vault.textOf("封存/想法.md")).toBe("# 想法\n");
  });

  test("moves a file up to the root", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("日記"));
    await moveFromMenu("2026-12-10.md");
    await userEvent.keyboard("/{Enter}");
    await expect.poll(() => vault.textOf("2026-12-10.md")).toBe("# 散步\n");
    expect(vault.textOf("日記/2026-12-10.md")).toBeUndefined();
  });

  test("afterwards the folders above the file are open, and focus is on its row", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await userEvent.keyboard("旅行{Enter}");
    await expect.element(row("想法.md")).toBeVisible();
    await expect.element(row("旅行")).toHaveAttribute("aria-expanded", "true");
    await expect.poll(focusedRow).toBe("日記/旅行/想法.md");
  });
});

describe("a move the dialog does not make", () => {
  test("a folder that already has the name, letters in any case, is said and not moved to", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "想法.md": "# 想法\n", "封存/想法.MD": "# 舊的\n" },
    });
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await userEvent.keyboard("封存");
    const said = "「封存」裡已經有「想法.MD」。";
    await expect.element(moveDialog().getByText(said)).toBeVisible();
    await expect.element(filterBox()).toHaveAccessibleDescription(said);
    await expect
      .element(moveDialog().getByRole("option", { name: /封存/ }))
      .toHaveAttribute("aria-disabled", "true");
    await expect.element(moveDialog().getByRole("button", { name: "搬移" })).toBeDisabled();
    await userEvent.keyboard("{Enter}");
    await expect.element(moveDialog()).toBeVisible();
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
    expect(vault.textOf("封存/想法.MD")).toBe("# 舊的\n");
  });

  test("Esc closes it, leaves the file where it was, and gives focus back to the row", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await userEvent.keyboard("封存{Escape}");
    await expect.poll(() => moveDialog().query()).toBeNull();
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
    expect(vault.textOf("封存/想法.md")).toBeUndefined();
    expect(focusedRow()).toBe("想法.md");
  });

  test("取消 closes it, leaving the file where it was", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await userEvent.click(moveDialog().getByRole("button", { name: "取消" }));
    await expect.poll(() => moveDialog().query()).toBeNull();
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
  });

  test("the folder the file is in already is marked, and moving there changes nothing", async () => {
    const vault = notes();
    const version = vault.versionOf("想法.md");
    await renderApp("/", ready(vault));
    await moveFromMenu("想法.md");
    await expect
      .element(moveDialog().getByRole("option", { name: /目前所在/ }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => moveDialog().query()).toBeNull();
    expect(vault.versionOf("想法.md")).toEqual(version);
    expect(focusedRow()).toBe("想法.md");
  });
});

describe("a move that fails", () => {
  test("says so, and leaves the file where it was", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    vault.failWrites(true);
    await moveFromMenu("想法.md");
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(noticeText).toContain("「想法」沒有搬移。");
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
    expect(focusedRow()).toBe("想法.md");
  });
});

describe("moving the open note", () => {
  test("moves the address and the breadcrumb to its new path, the editor still showing it", async () => {
    const { router } = await renderApp("/n/想法.md", ready(notes()));
    await expect.poll(editorText).toBe("# 想法\n");
    await moveFromMenu("想法.md");
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/封存/想法.md");
    await expect.poll(breadcrumb).toContain("封存");
    expect(breadcrumb()).toContain("想法.md");
    await expect.poll(editorText).toBe("# 想法\n");
    await expect.element(row("想法.md")).toHaveAttribute("aria-current", "page");
  });
});
