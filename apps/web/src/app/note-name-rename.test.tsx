import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("日記本"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const walk = () =>
  createMemoryVault({
    name: "日記本",
    files: {
      "日記/散步.md": "# 河堤\n傍晚沿著河堤走到第二座橋。\n",
      "日記/早餐.md": "",
      "日記/Walk.md": "",
      "想法.md": "走過[[散步]]之後。\n",
    },
  });

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
/** The note name, as a box to type the new name in. */
const nameField = () => page.getByRole("textbox", { name: "筆記名稱" });
const shownName = () => document.querySelector(".note-name")?.textContent;
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const breadcrumb = () => document.querySelector(".breadcrumb")?.textContent;
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");
/** What the note name says is wrong with the name typed, if anything. */
const problem = () => {
  const id = nameField().element().getAttribute("aria-describedby");
  return id === null ? undefined : document.getElementById(id)?.textContent;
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
const nameHasFocus = () => document.activeElement === nameField().element();
/** The files in `vault`, by path. */
const pathsIn = (vault: MemoryVault) =>
  ["日記/散步.md", "日記/散步到河.md", "日記/早餐.md", "日記/Walk.md", "想法.md"].filter(
    (path) => vault.textOf(path) !== undefined,
  );
const selectAll = "{ControlOrMeta>}a{/ControlOrMeta}";

/** `vault`, and every move it is asked to make, as `from → to`. */
const loggingMoves = (vault: MemoryVault) => {
  const moves: string[] = [];
  const logged: MemoryVault = {
    ...vault,
    moveFile: (from, to, expected) => {
      moves.push(`${from} → ${to}`);
      return vault.moveFile(from, to, expected);
    },
  };
  return { vault: logged, moves };
};

/** Opens `path` in an app on `vault`, with time that moves only when the test says. */
const openNote = async (vault: MemoryVault, path: string, shownText: string) => {
  const clock = createManualClock();
  const { router } = await renderApp(`/n/${path}`, ready(vault), { clock });
  await expect.poll(editorText).toBe(shownText);
  return { clock, router };
};

const openWalk = (vault: MemoryVault) =>
  openNote(vault, "日記/散步.md", "# 河堤\n傍晚沿著河堤走到第二座橋。\n");

/** Clicks the note name and types `name` over it. */
const typeName = async (name: string) => {
  await userEvent.click(nameField());
  await userEvent.keyboard(`${selectAll}${name}`);
};

/**
 * Renames the note 散步 to 河邊 with Enter and waits for it: a rename the
 * keys before it started would have asked the vault for its move first.
 */
const renameToRiverside = async (router: Awaited<ReturnType<typeof openWalk>>["router"]) => {
  await typeName("河邊");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => addressOf(router)).toBe("/n/日記/河邊.md");
};

describe("renaming a note from its note name", () => {
  test("Enter renames the note and rewrites the links to it", async () => {
    const vault = walk();
    const { router } = await openWalk(vault);
    await typeName("散步到河");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/日記/散步到河.md");
    expect(vault.textOf("日記/散步到河.md")).toBe("# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    expect(vault.textOf("日記/散步.md")).toBeUndefined();
    await expect.poll(() => vault.textOf("想法.md")).toBe("走過[[散步到河]]之後。\n");
    await expect.poll(shownName).toBe("散步到河");
  });

  test("Enter puts the caret at the start of the renamed note's text", async () => {
    const vault = walk();
    const { router } = await openWalk(vault);
    await typeName("散步到河");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/日記/散步到河.md");
    await expect.poll(caretInEditor).toEqual({ line: 0, column: 0 });
    await userEvent.keyboard("X");
    await expect.poll(editorText).toBe("X# 河堤\n傍晚沿著河堤走到第二座橋。\n");
  });

  test("leaving it renames the note", async () => {
    const vault = walk();
    const { router } = await openWalk(vault);
    await typeName("散步到河");
    await userEvent.click(editor());
    await expect.poll(() => addressOf(router)).toBe("/n/日記/散步到河.md");
    expect(vault.textOf("日記/散步.md")).toBeUndefined();
  });

  test("the tree, the breadcrumb, the address and the recent notes all take the new name", async () => {
    const vault = walk();
    const { router } = await renderApp("/n/想法.md", ready(vault), { clock: createManualClock() });
    await expect.poll(editorText).toBe("走過[[散步]]之後。\n");
    await userEvent.click(row("日記"));
    await userEvent.click(row("散步.md"));
    await expect.poll(editorText).toBe("# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    await typeName("散步到河");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/日記/散步到河.md");
    await expect.element(row("散步到河.md")).toBeVisible();
    expect(row("散步.md").query()).toBeNull();
    await expect.poll(breadcrumb).toContain("散步到河");
    await userEvent.click(row("想法.md"));
    await expect.poll(editorText).toBe("走過[[散步到河]]之後。\n");
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    const recent = () =>
      Array.from(
        document.querySelectorAll("dialog[open] [role=option] .quick-switcher-name"),
        (option) => option.textContent,
      );
    await expect.poll(recent).toEqual(["散步到河"]);
  });

  test("Esc leaves the name as it was and puts the caret at the start of the text", async () => {
    const vault = walk();
    const { router } = await openWalk(vault);
    await typeName("散步到河");
    await userEvent.keyboard("{Escape}");
    await expect.poll(caretInEditor).toEqual({ line: 0, column: 0 });
    expect(shownName()).toBe("散步");
    expect(addressOf(router)).toBe("/n/日記/散步.md");
    expect(pathsIn(vault)).toContain("日記/散步.md");
    expect(pathsIn(vault)).not.toContain("日記/散步到河.md");
  });

  test("Enter on a name cleared puts the name back as it was", async () => {
    const vault = walk();
    const { router } = await openWalk(vault);
    await userEvent.click(nameField());
    await userEvent.keyboard(`${selectAll}{Backspace}`);
    await expect.poll(problem).toBe("名稱不能是空白。");
    await userEvent.keyboard("{Enter}");
    await expect.poll(shownName).toBe("散步");
    expect(addressOf(router)).toBe("/n/日記/散步.md");
    expect(vault.textOf("日記/散步.md")).toBe("# 河堤\n傍晚沿著河堤走到第二座橋。\n");
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's Enter (%s) picks a candidate and does not rename", async (_, composing) => {
    const { vault, moves } = loggingMoves(walk());
    const { router } = await openWalk(vault);
    await typeName("散步到河");
    nameField()
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...composing }));
    expect(nameHasFocus()).toBe(true);
    await renameToRiverside(router);
    expect(moves).toEqual(["日記/散步.md → 日記/河邊.md"]);
  });

  test.each([
    ["a slash", "河/堤", "名稱不能有「/」或「\\」。"],
    ["a leading dot", ".散步", "名稱不能以「.」開頭。"],
    ["only spaces", "  ", "名稱不能是空白。"],
  ])("a name with %s is said under the name, and Enter does not rename", async (_, name, said) => {
    const { vault, moves } = loggingMoves(walk());
    const { router } = await openWalk(vault);
    await typeName(name);
    await expect.poll(problem).toBe(said);
    await expect.element(nameField()).toHaveAttribute("aria-invalid", "true");
    await userEvent.keyboard("{Enter}");
    expect(nameHasFocus()).toBe(true);
    expect(problem()).toBe(said);
    await renameToRiverside(router);
    expect(moves).toEqual(["日記/散步.md → 日記/河邊.md"]);
  });

  test("a name taken in the folder is said as it is typed, Enter staying in the name", async () => {
    const { vault, moves } = loggingMoves(walk());
    const { router } = await openWalk(vault);
    await typeName("早餐");
    await expect.poll(problem).toBe("這個目錄裡已經有「早餐.md」。");
    await userEvent.keyboard("{Enter}");
    expect(nameHasFocus()).toBe(true);
    expect(shownName()).toBe("早餐");
    await renameToRiverside(router);
    expect(moves).toEqual(["日記/散步.md → 日記/河邊.md"]);
    expect(vault.textOf("日記/早餐.md")).toBe("");
  });

  test("a name taken in another case or width is taken too, and leaving puts the name back", async () => {
    const vault = walk();
    await openWalk(vault);
    await typeName("ｗａｌｋ");
    await expect.poll(problem).toBe("這個目錄裡已經有「Walk.md」。");
    await userEvent.click(editor());
    await expect.poll(shownName).toBe("散步");
    expect(problem()).toBeUndefined();
    expect(pathsIn(vault)).toEqual(["日記/散步.md", "日記/早餐.md", "日記/Walk.md", "想法.md"]);
  });

  test("a file just made outside Kushi under the name stops the rename, which says so", async () => {
    const vault = walk();
    const { router } = await openWalk(vault);
    vault.writeOutside("日記/散步到河.md", "外面寫的。\n");
    await typeName("散步到河");
    expect(problem()).toBeUndefined();
    await userEvent.keyboard("{Enter}");
    await expect.poll(problem).toBe("這個目錄裡已經有「散步到河.md」。");
    expect(nameHasFocus()).toBe(true);
    expect(addressOf(router)).toBe("/n/日記/散步.md");
    expect(vault.textOf("日記/散步到河.md")).toBe("外面寫的。\n");
    expect(vault.textOf("日記/散步.md")).toBe("# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    expect(noticeText()).toBe("");
  });

  test("a note gone outside Kushi says so, and nothing is renamed", async () => {
    const vault = walk();
    const { router } = await openWalk(vault);
    vault.deleteOutside("日記/散步.md");
    vault.writeOutside("日記/河邊.md", "# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    await typeName("散步到河");
    await userEvent.keyboard("{Enter}");
    await expect.poll(noticeText).toBe("「散步」已經不在原來的位置，可能被刪除或移動了。關閉");
    expect(shownName()).toBe("散步");
    expect(addressOf(router)).toBe("/n/日記/散步.md");
    expect(vault.textOf("日記/散步到河.md")).toBeUndefined();
    expect(vault.textOf("日記/河邊.md")).toBe("# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    expect(vault.textOf("想法.md")).toBe("走過[[散步]]之後。\n");
  });
});

describe("moving between the note name and the note's text", () => {
  test("↓ in the note name puts the caret at the start of the text", async () => {
    await openWalk(walk());
    await userEvent.click(nameField());
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(caretInEditor).toEqual({ line: 0, column: 0 });
  });

  test("↑ on the text's first line puts the focus in the note name", async () => {
    await openWalk(walk());
    await userEvent.click(editor());
    await userEvent.keyboard("{Control>}{Home}{/Control}{ArrowRight}{ArrowRight}");
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(nameHasFocus).toBe(true);
    await userEvent.keyboard("到河{Enter}");
    await expect.poll(() => document.querySelector(".note-name")?.textContent).toBe("散步到河");
  });

  test("↑ on the text's second line stays in the text", async () => {
    // Narrow enough for the text to wrap.
    await page.viewport(240, 896);
    await openWalk(walk());
    await userEvent.click(editor());
    await userEvent.keyboard("{Control>}{End}{/Control}{ArrowLeft}{ArrowUp}");
    expect(nameHasFocus()).toBe(false);
    expect(caretInEditor()?.line).toBeGreaterThan(0);
  });
});
