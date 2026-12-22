import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  addressOf,
  openCommandPalette,
  renderApp,
  showFileTreeIn,
  unmountApps,
} from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const notes = () =>
  createMemoryVault({
    name: "筆記庫",
    files: { "想法.md": "# 想法\n", "日記/散步.md": "# 散步\n" },
  });

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const nameField = () => page.getByRole("textbox", { name: "筆記名稱" });
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
/** The labels of the menu's items, a group's end as `|`. */
const menuLayout = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      '.entry-menu [role="menuitem"], .entry-menu .menu-separator',
    ),
    (element) =>
      element.getAttribute("role") === "menuitem"
        ? (element.firstChild?.textContent ?? element.textContent)
        : "|",
  );
/** The text selected now, and whether all of it is in the note name. */
const selectedInName = () => {
  const selection = getSelection();
  const node = selection?.anchorNode;
  return node != null && nameField().element().contains(node) ? selection?.toString() : undefined;
};
/** Where the caret is in the editor, as a line and a column; undefined when it is not there. */
const caretInEditor = () => {
  const selection = getSelection();
  const node = selection?.focusNode;
  if (selection === null || node == null || !editor().contains(node)) return undefined;
  const lines = Array.from(editor().querySelectorAll(".kushi-line"));
  const line = lines.findIndex((element) => element.contains(node));
  const before = document.createRange();
  before.setStart(lines[line] ?? panic("no line"), 0);
  before.setEnd(node, selection.focusOffset);
  return { line, column: before.toString().length };
};

/** Chooses 新增筆記 from the menu of the folder named `name`. */
const newNoteIn = async (name: string) => {
  await userEvent.click(row(name), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "新增筆記" }));
};

/** Opens the menu of the file tree's blank space: the root's. */
const openBlankMenu = async () => {
  await expect.element(row("想法.md")).toBeVisible();
  const tree =
    document.querySelector<HTMLElement>('nav[aria-label="目錄樹"]') ?? panic("no file tree");
  const { height } = tree.getBoundingClientRect();
  await userEvent.click(tree, { button: "right", position: { x: 8, y: height - 8 } });
};

/** Chooses 新增筆記 from the menu of the file tree's blank space: the root. */
const newNoteAtTop = async () => {
  await openBlankMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "新增筆記" }));
};

describe("making a note from the file tree (新增筆記)", () => {
  test("新增筆記 comes first in a folder's menu and the blank space's, before 新增目錄", async () => {
    await renderApp("/", ready(notes()));
    await userEvent.click(row("日記"), { button: "right" });
    await expect.poll(() => menuLayout().slice(0, 3)).toEqual(["新增筆記", "新增目錄", "|"]);
    await userEvent.keyboard("{Escape}");
    await openBlankMenu();
    await expect.poll(menuLayout).toEqual(["新增筆記", "新增目錄"]);
  });

  test("a folder's 新增筆記 makes 未命名.md there and opens it, 未命名 selected in its note name", async () => {
    const vault = notes();
    const { router } = await renderApp("/", ready(vault));
    await newNoteIn("日記");
    await expect.poll(() => addressOf(router)).toBe("/n/日記/未命名.md");
    expect(vault.textOf("日記/未命名.md")).toBe("");
    await expect.element(row("未命名.md")).toBeVisible();
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "true");
    await expect.element(nameField()).toHaveFocus();
    expect(selectedInName()).toBe("未命名");
  });

  test.each([
    ["no note open", "/"],
    ["a note open", "/n/想法.md"],
  ])("with %s, typing once the name has the focus replaces 未命名", async (_, at) => {
    await renderApp(at, ready(notes()));
    await newNoteIn("日記");
    await expect.element(nameField()).toHaveFocus();
    expect(selectedInName()).toBe("未命名");
    await userEvent.keyboard("abc");
    await expect.poll(() => nameField().element().textContent).toBe("abc");
  });

  test("the blank space's 新增筆記 makes 未命名.md at the top", async () => {
    const vault = notes();
    const { router } = await renderApp("/", ready(vault));
    await newNoteAtTop();
    await expect.poll(() => addressOf(router)).toBe("/n/未命名.md");
    expect(vault.textOf("未命名.md")).toBe("");
    await expect.element(nameField()).toHaveFocus();
  });

  test.each([
    [["未命名.md"], "未命名 2.md"],
    [["未命名.MD"], "未命名 2.md"],
    // An ideographic space is a space in another width.
    [["未命名.md", "未命名　2.md"], "未命名 3.md"],
  ])("with %j already there, it makes %s", async (there, made) => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "想法.md": "", ...Object.fromEntries(there.map((path) => [path, "舊的"])) },
    });
    const { router } = await renderApp("/", ready(vault));
    await newNoteAtTop();
    await expect.poll(() => addressOf(router)).toBe(`/n/${made}`);
    for (const path of there) expect(vault.textOf(path)).toBe("舊的");
    expect(vault.textOf(made)).toBe("");
  });

  test("Enter names the note, the caret then on the first line of its text", async () => {
    const vault = notes();
    const { router } = await renderApp("/", ready(vault), { clock: createManualClock() });
    await newNoteIn("日記");
    await expect.element(nameField()).toHaveFocus();
    await userEvent.keyboard("早餐{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/日記/早餐.md");
    expect(vault.textOf("日記/早餐.md")).toBe("");
    expect(vault.textOf("日記/未命名.md")).toBeUndefined();
    await expect.poll(caretInEditor).toEqual({ line: 0, column: 0 });
  });

  test("a name taken is said under the note name, and Enter leaves it as it is", async () => {
    const vault = notes();
    const { router } = await renderApp("/", ready(vault));
    await newNoteIn("日記");
    await expect.element(nameField()).toHaveFocus();
    await userEvent.keyboard("散步{Enter}");
    await expect.element(nameField()).toHaveAttribute("aria-invalid", "true");
    expect(addressOf(router)).toBe("/n/日記/未命名.md");
    expect(vault.textOf("日記/散步.md")).toBe("# 散步\n");
  });

  test("Esc keeps 未命名, the caret then in the text; the note stays though nothing was written", async () => {
    const vault = notes();
    const { router } = await renderApp("/", ready(vault));
    await newNoteIn("日記");
    await expect.element(nameField()).toHaveFocus();
    await userEvent.keyboard("早餐{Escape}");
    await expect.poll(caretInEditor).toEqual({ line: 0, column: 0 });
    expect(nameField().element().textContent).toBe("未命名");
    expect(addressOf(router)).toBe("/n/日記/未命名.md");
    await userEvent.click(row("想法.md"));
    await expect.poll(() => addressOf(router)).toBe("/n/想法.md");
    expect(vault.textOf("日記/未命名.md")).toBe("");
  });

  test("a 未命名.md made outside Kushi since the listing is not overwritten: the next number is used", async () => {
    const vault = notes();
    const { router } = await renderApp("/", ready(vault));
    await expect.element(row("想法.md")).toBeVisible();
    vault.writeOutside("未命名.md", "外面寫的");
    await newNoteAtTop();
    await expect.poll(() => addressOf(router)).toBe("/n/未命名 2.md");
    expect(vault.textOf("未命名.md")).toBe("外面寫的");
    expect(vault.textOf("未命名 2.md")).toBe("");
  });
});

/** Presses ＋ 新增筆記 at the bottom of the sidebar. */
const pressNewNote = () =>
  userEvent.click(
    page.getByRole("complementary").getByRole("button", { name: "新增筆記", exact: true }),
  );

/** Runs 新增筆記 from the command palette. */
const runNewNote = async () => {
  await openCommandPalette();
  await userEvent.keyboard("新增筆記{Enter}");
};

describe.each([
  ["the sidebar's ＋ 新增筆記", pressNewNote],
  ["the command palette's 新增筆記", runNewNote],
])("making a note from %s", (_, makeNote) => {
  test("makes 未命名.md at the top, not beside the note open, and opens it, 未命名 selected in its note name", async () => {
    const vault = notes();
    const { router } = await renderApp("/n/日記/散步.md", ready(vault));
    await expect.element(row("想法.md")).toBeVisible();
    await makeNote();
    await expect.poll(() => addressOf(router)).toBe("/n/未命名.md");
    expect(vault.textOf("未命名.md")).toBe("");
    await expect.element(row("未命名.md")).toBeVisible();
    await expect.element(nameField()).toHaveFocus();
    expect(selectedInName()).toBe("未命名");
  });

  test("a 未命名.md there, listed or made outside Kushi since, is left as it is: the next number is used", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "想法.md": "", "未命名.md": "舊的" },
    });
    const { router } = await renderApp("/", ready(vault));
    await expect.element(row("想法.md")).toBeVisible();
    vault.writeOutside("未命名 2.md", "外面寫的");
    await makeNote();
    await expect.poll(() => addressOf(router)).toBe("/n/未命名 3.md");
    expect(vault.textOf("未命名.md")).toBe("舊的");
    expect(vault.textOf("未命名 2.md")).toBe("外面寫的");
    expect(vault.textOf("未命名 3.md")).toBe("");
  });
});

test("a double click on ＋ 新增筆記 makes one note", async () => {
  const vault = notes();
  const { router } = await renderApp("/", ready(vault));
  await expect.element(row("想法.md")).toBeVisible();
  await userEvent.dblClick(page.getByRole("button", { name: "新增筆記", exact: true }));
  await expect.poll(() => addressOf(router)).toBe("/n/未命名.md");
  await expect.element(nameField()).toHaveFocus();
  expect(vault.textOf("未命名 2.md")).toBeUndefined();
});
