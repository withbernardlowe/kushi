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
    files: { "日記/散步.md": "# 河堤\n傍晚沿著河堤走到第二座橋。\n", "想法.md": "" },
  });

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");
/** The note name at the top of the text column, as it reads. */
const shownName = () => document.querySelector(".note-name")?.textContent;
/** The note name at the top of the text column. */
const noteName = () => page.getByRole("heading", { level: 1, name: "散步", exact: true });
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const fontOf = (element: Element) => {
  const style = getComputedStyle(element);
  return { size: Number.parseFloat(style.fontSize), family: style.fontFamily };
};
/** The window gets focus back, as when switching back to Kushi from another app. */
const focusBack = () => window.dispatchEvent(new FocusEvent("focus"));
const undoKeys = "{ControlOrMeta>}z{/ControlOrMeta}";

/** Opens `path` in an app on `vault`, with time that moves only when the test says. */
const openNote = async (vault: MemoryVault, path: string, shownText: string) => {
  const clock = createManualClock();
  const { router } = await renderApp(`/n/${path}`, ready(vault), { clock });
  await expect.poll(editorText).toBe(shownText);
  return { clock, router };
};

describe("the note name", () => {
  test("shows the file name without .md or # above the note's text", async () => {
    await openNote(walk(), "日記/散步.md", "# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    await expect.element(noteName()).toBeVisible();
    const name = noteName().element();
    expect(name.textContent).toBe("散步");
    const text = document.querySelector(".kushi-editor-text");
    expect(
      text !== null && name.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("is not in the note's text: opening the note writes nothing", async () => {
    const vault = walk();
    const { clock } = await openNote(vault, "日記/散步.md", "# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    await expect.element(noteName()).toBeVisible();
    clock.advance(1000);
    expect(vault.textOf("日記/散步.md")).toBe("# 河堤\n傍晚沿著河堤走到第二座橋。\n");
  });

  test("is not in the note's text: what is saved is only what the editor holds", async () => {
    const vault = walk();
    const { clock } = await openNote(vault, "想法.md", "");
    await userEvent.click(editor());
    await userEvent.keyboard("早上");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("想法.md")).toBe("早上");
    expect(shownName()).toBe("想法");
  });

  test("undo does not reach it", async () => {
    await openNote(walk(), "想法.md", "");
    await userEvent.click(editor());
    await userEvent.keyboard("早上");
    await expect.poll(editorText).toBe("早上");
    await userEvent.keyboard(`${undoKeys}${undoKeys}${undoKeys}`);
    await expect.poll(editorText).toBe("");
    expect(shownName()).toBe("想法");
  });

  test("is set a step above H1, about 1.2 times it, in the note's font", async () => {
    await openNote(walk(), "日記/散步.md", "# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    const name = fontOf(noteName().element());
    const h1 = fontOf(
      document.querySelector(".kushi-line[data-level='1']") ?? panic("no H1 on screen"),
    );
    const text = fontOf(document.querySelector(".kushi-editor") ?? panic("no editor on screen"));
    expect(name.size).toBeGreaterThan(h1.size);
    expect(name.size / h1.size).toBeCloseTo(1.2, 1);
    expect(name.family).toBe(text.family);
    expect(name.family).toBe(h1.family);
  });

  test("takes the new name when the note is renamed in Kushi", async () => {
    const { router } = await openNote(
      walk(),
      "日記/散步.md",
      "# 河堤\n傍晚沿著河堤走到第二座橋。\n",
    );
    await userEvent.click(row("散步.md"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
    await userEvent.keyboard("散步到河{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/日記/散步到河.md");
    await expect.poll(shownName).toBe("散步到河");
  });

  test("keeps its name when the note is renamed outside Kushi, which says the note is gone", async () => {
    const vault = walk();
    await openNote(vault, "日記/散步.md", "# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    vault.deleteOutside("日記/散步.md");
    vault.writeOutside("日記/散步到河.md", "# 河堤\n傍晚沿著河堤走到第二座橋。\n");
    focusBack();
    await expect.poll(noticeText).toBe("「散步」已經不在原來的位置，可能被刪除或移動了。關閉");
    expect(shownName()).toBe("散步");
  });
});
