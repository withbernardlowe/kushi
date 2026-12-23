import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import {
  inChromium,
  mouse,
  ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  whileRunning,
} from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { platform } from "../editor/view/index.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps, vaultMenuButton } from "./testing.tsx";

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
      "寫作.md": "# 寫作\n",
      "日記/2026-12-10.md": "# 散步\n",
      "工作/會議/產品會議.md": "# 產品\n",
      "工作/產品規劃.md": "# 規劃\n",
      "附件/想法.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    },
  });

/** The notes listed; the row creating a note has its own tests (quick-switcher-create.test.tsx). */
const NOTE_OPTIONS = "dialog[open] [role=option]:not(.quick-switcher-create)";
/** The quick switcher, while it is open. */
const switcher = () => page.getByRole("dialog", { name: "快速切換" });
/** The box a note's name is typed into. */
const searchBox = () => switcher().getByRole("combobox");
/** What the quick switcher lists, each as its name and its folder. */
const listed = () =>
  Array.from(document.querySelectorAll(NOTE_OPTIONS), (option) => [
    option.querySelector(".quick-switcher-name")?.textContent,
    option.querySelector(".quick-switcher-folder")?.textContent,
  ]);
const listedNames = () => listed().map(([name]) => name);
/** `element`'s text, each bold run of it in brackets. */
const boldIn = (element: Element | null | undefined): string =>
  Array.from(element?.childNodes ?? [], (node) =>
    node instanceof HTMLElement && getComputedStyle(node).fontWeight === "600"
      ? `[${node.textContent}]`
      : node.textContent,
  ).join("");
/** What the quick switcher lists, each as its name and its folder, what matched in brackets. */
const listedBold = () =>
  Array.from(document.querySelectorAll(NOTE_OPTIONS), (option) => [
    boldIn(option.querySelector(".quick-switcher-name")),
    boldIn(option.querySelector(".quick-switcher-folder")),
  ]);
/** The option chosen now, by its name. */
const chosen = () => {
  const id = searchBox().element().getAttribute("aria-activedescendant");
  return id === null
    ? undefined
    : document.getElementById(id)?.querySelector(".quick-switcher-name")?.textContent;
};

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
/** A row of the file tree, by its name. */
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });

/** Presses the quick switcher's shortcut: ⌘O on Apple platforms, Ctrl+O elsewhere. */
const pressShortcut = () => userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");

/** Opens the quick switcher on its shortcut, and waits for the focus in its box. */
const openSwitcher = async () => {
  await pressShortcut();
  await expect.element(searchBox()).toHaveFocus();
};

describe("opening the quick switcher", () => {
  test("its shortcut opens it from the editor, the focus in its box", async () => {
    await renderApp("/n/想法.md", ready(notes()));
    await expect.poll(editorText).toBe("# 想法\n");
    editor().focus();
    await openSwitcher();
    await expect.element(switcher()).toBeVisible();
  });

  test("its shortcut opens it from the file tree", async () => {
    await renderApp("/", ready(notes()));
    await userEvent.click(row("想法.md"));
    await expect.poll(editorText).toBe("# 想法\n");
    row("寫作.md").element().focus();
    await openSwitcher();
  });

  test("its shortcut opens it from the box renaming a file", async () => {
    await renderApp("/", ready(notes()));
    row("想法.md").element().focus();
    await userEvent.keyboard("{F2}");
    await expect.element(page.getByRole("textbox", { name: "新的名稱" })).toHaveFocus();
    await openSwitcher();
  });
});

describe("搜尋 in the sidebar", () => {
  /** 搜尋, under the vault menu. */
  const search = () => page.getByRole("complementary").getByRole("button", { name: /^搜尋/u });

  test("shows the quick switcher's shortcut, and a click opens the quick switcher", async () => {
    await renderApp("/", ready(notes()));
    await expect
      .element(search())
      .toHaveTextContent(platform() === "apple" ? "搜尋⌘O" : "搜尋Ctrl+O");
    await userEvent.click(search());
    await expect.element(switcher()).toBeVisible();
    await expect.element(searchBox()).toHaveFocus();
    await expect.element(searchBox()).toHaveValue("");
  });

  test("Tab goes to it from the vault menu, Enter opens the quick switcher, and Esc comes back to it", async () => {
    await renderApp("/", ready(notes()));
    await expect.element(row("想法.md")).toBeVisible();
    vaultMenuButton().element().focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(search()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(searchBox()).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => switcher().query()).toBeNull();
    await expect.element(search()).toHaveFocus();
  });
});

describe("how it is laid out", () => {
  const boxOf = (element: Element) => element.getBoundingClientRect();
  /** Where the text of an element starts, from the window's left edge. */
  const textStart = (element: Element) => {
    const style = getComputedStyle(element);
    return (
      boxOf(element).left +
      Number.parseFloat(style.borderInlineStartWidth) +
      Number.parseFloat(style.paddingInlineStart)
    );
  };
  const options = () => Array.from(document.querySelectorAll("dialog[open] [role=option]"));

  test("what is typed starts where the rows' text does, in a 48px box with no outline", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    const input = searchBox().element();
    const style = getComputedStyle(input);
    expect(boxOf(input).height).toBe(48);
    expect(style.fontSize).toBe("16px");
    expect(style.outlineStyle).toBe("none");
    expect(style.borderStyle).toBe("none");
    const name = document.querySelector("dialog[open] .quick-switcher-name") ?? panic("no row");
    expect(textStart(input)).toBeCloseTo(boxOf(name).left, 0);
  });

  test("each row is 32px high, the one creating a note too", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("會議");
    await expect.poll(() => options().length).toBe(2);
    expect(options().map((option) => boxOf(option).height)).toEqual([32, 32]);
  });

  test("its top edge stays where it is as typing shortens the list", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await expect.poll(() => options().length).toBe(5);
    const { top, height } = boxOf(switcher().element());
    await userEvent.keyboard("會議");
    await expect.poll(() => options().length).toBe(2);
    expect(boxOf(switcher().element()).top).toBe(top);
    expect(boxOf(switcher().element()).height).toBeLessThan(height);
  });
});

describe("closing it without opening a note", () => {
  test("Esc closes it, the focus and the caret back where they were", async () => {
    const { router } = await renderApp("/n/想法.md", ready(notes()));
    await expect.poll(editorText).toBe("# 想法\n");
    editor().focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await openSwitcher();
    await userEvent.keyboard("寫作{Escape}");
    await expect.poll(() => switcher().query()).toBeNull();
    expect(document.activeElement).toBe(editor());
    await userEvent.keyboard("X");
    await expect.poll(editorText).toBe("# X想法\n");
    expect(addressOf(router)).toBe("/n/想法.md");
  });

  test("a click outside it closes it, the focus back where it was", async () => {
    await renderApp("/", ready(notes()));
    row("寫作.md").element().focus();
    await openSwitcher();
    // The dialog is in the middle at the top: its backdrop is clear at the bottom left.
    await userEvent.click(document.body, { position: { x: 5, y: window.innerHeight - 5 } });
    await expect.poll(() => switcher().query()).toBeNull();
    expect(document.activeElement).toBe(row("寫作.md").element());
  });
});

describe("in a browser without closedby, as Safari", () => {
  /** Opens it, and has the browser do with it what it does when it does not know `closedby`. */
  const openInSafari = async () => {
    await renderApp("/", ready(notes()));
    await expect.element(row("想法.md")).toBeVisible();
    await pressShortcut();
    await expect.element(searchBox()).toHaveFocus();
    switcher().element().removeAttribute("closedby");
  };

  test("a click outside it closes it, one on it does not", async () => {
    await openInSafari();
    const { left, top } = switcher().element().getBoundingClientRect();
    await mouse.click(left + 3, top + 3);
    await expect.element(switcher()).toBeVisible();
    await mouse.click(5, innerHeight - 5);
    await expect.element(switcher()).not.toBeInTheDocument();
  });

  test("a press in it let go outside leaves it open", async () => {
    await openInSafari();
    const { left, top } = switcher().element().getBoundingClientRect();
    await mouse.down(left + 3, top + 3);
    await mouse.up(5, innerHeight - 5);
    await expect.element(switcher()).toBeVisible();
  });
});

describe("what it lists", () => {
  test("with nothing typed, the first ten notes by name, no other file", async () => {
    const files: Record<string, string> = { "a.png": "" };
    for (let index = 1; index <= 12; index++) files[`筆記${index}.md`] = "";
    await renderApp("/", ready(createMemoryVault({ name: "筆記庫", files })));
    await openSwitcher();
    await expect
      .poll(listedNames)
      .toEqual(Array.from({ length: 10 }, (_, index) => `筆記${index + 1}`));
  });

  test("typing filters and ranks notes as the link suggestions do, each with its folder", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("想法");
    // The image of the same name is not a note.
    expect(listed()).toEqual([["想法", "/"]]);
    await userEvent.keyboard("{Control>}a{/Control}產品");
    expect(listed()).toEqual([
      ["產品規劃", "工作"],
      ["產品會議", "工作/會議"],
    ]);
    await userEvent.keyboard("{Control>}a{/Control}會議 產品");
    expect(listed()).toEqual([["產品會議", "工作/會議"]]);
    await userEvent.keyboard("{Control>}a{/Control}沒有這篇");
    expect(listed()).toEqual([]);
    // Only the row creating a note is listed (quick-switcher-create.test.tsx).
    await expect
      .element(switcher().getByRole("option", { name: /^建立〈沒有這篇〉/ }))
      .toBeVisible();
  });

  test("what matched is bold in the name and the folder, in ink", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("會議 產品");
    await expect.poll(listedBold).toEqual([["[產品][會議]", "工作/[會議]"]]);
    const bold = document.querySelector("dialog[open] .quick-switcher-folder mark");
    const option = document.querySelector("dialog[open] [role=option]");
    expect(bold && getComputedStyle(bold).color).toBe(option && getComputedStyle(option).color);
    expect(bold && getComputedStyle(bold).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  test("a letter matched in another width or case is bold as written", async () => {
    await renderApp(
      "/",
      ready(createMemoryVault({ name: "筆記庫", files: { "ＡＢＣ筆記.md": "" } })),
    );
    await openSwitcher();
    await userEvent.keyboard("abc");
    await expect.poll(listedBold).toEqual([["[ＡＢＣ]筆記", "/"]]);
  });

  test("the box is a combobox over a listbox, the chosen option its active descendant", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("產品");
    const listbox = switcher().getByRole("listbox");
    await expect.element(listbox).toBeVisible();
    await expect
      .element(searchBox())
      .toHaveAttribute("aria-controls", listbox.element().getAttribute("id"));
    expect(chosen()).toBe("產品規劃");
    await expect
      .element(switcher().getByRole("option", { name: /產品規劃/ }))
      .toHaveAttribute("aria-selected", "true");
  });

  test("says it is listing the files until the vault is first listed, then lists them", async () => {
    const vault = notes();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: MemoryVault = {
      ...vault,
      listTree: async () => {
        await held;
        return vault.listTree();
      },
    };
    await renderApp("/", ready(slow));
    await openSwitcher();
    await userEvent.keyboard("想法");
    await expect.element(switcher().getByText("正在列出檔案…")).toBeVisible();
    release();
    await expect.poll(listed).toEqual([["想法", "/"]]);
  });
});

describe("opening a note from it", () => {
  test("↑↓ choose a note and Enter opens it: the address and the editor change to it", async () => {
    const { router } = await renderApp("/n/想法.md", ready(notes()));
    await expect.poll(editorText).toBe("# 想法\n");
    await openSwitcher();
    await userEvent.keyboard("產品");
    expect(chosen()).toBe("產品規劃");
    await userEvent.keyboard("{ArrowDown}");
    expect(chosen()).toBe("產品會議");
    await userEvent.keyboard("{ArrowDown}");
    expect(chosen()).toBe("建立〈產品〉");
    await userEvent.keyboard("{ArrowDown}");
    expect(chosen()).toBe("建立〈產品〉");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowDown}{Enter}");
    await expect.poll(() => switcher().query()).toBeNull();
    await expect.poll(() => addressOf(router)).toBe("/n/工作/會議/產品會議.md");
    await expect.poll(editorText).toBe("# 產品\n");
  });

  test("a click on a note opens it", async () => {
    const { router } = await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("寫作");
    await userEvent.click(switcher().getByRole("option", { name: /寫作/ }));
    await expect.poll(() => addressOf(router)).toBe("/n/寫作.md");
    await expect.poll(editorText).toBe("# 寫作\n");
    expect(switcher().query()).toBeNull();
  });

  test("choosing the note open now only closes it, the caret where it was", async () => {
    const { router } = await renderApp("/n/想法.md", ready(notes()));
    await expect.poll(editorText).toBe("# 想法\n");
    editor().focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await openSwitcher();
    await userEvent.keyboard("想法{Enter}");
    await expect.poll(() => switcher().query()).toBeNull();
    expect(addressOf(router)).toBe("/n/想法.md");
    expect(document.activeElement).toBe(editor());
    await userEvent.keyboard("X");
    await expect.poll(editorText).toBe("# X想法\n");
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's Enter or arrow (%s) is the IME's, not the switcher's", async (_, composing) => {
    const { router } = await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("產品");
    for (const key of ["ArrowDown", "Enter"]) {
      searchBox()
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...composing }));
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(chosen()).toBe("產品規劃");
    await expect.element(switcher()).toBeVisible();
    expect(addressOf(router)).toBe("/");
  });

  // A composition over CDP (docs/agents/editor-input.md): only Chromium.
  test.runIf(inChromium)(
    "while composing, the list stays as it was and ↑↓ and Enter are the IME's",
    async () => {
      const { router } = await renderApp("/", ready(notes()));
      await openSwitcher();
      // Nothing typed yet: every note is listed.
      await expect.poll(listed).toHaveLength(5);
      const before = listed();
      await cdp().send("Input.imeSetComposition", {
        text: "ㄔㄢˇ",
        selectionStart: 3,
        selectionEnd: 3,
      });
      await expect.element(searchBox()).toHaveValue("ㄔㄢˇ");
      for (const [key, keyCode] of [
        ["ArrowDown", 40],
        ["Enter", 13],
      ] as const) {
        await cdp().send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Process",
          code: key,
          windowsVirtualKeyCode: 229,
          nativeVirtualKeyCode: 229,
        });
        await cdp().send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key,
          code: key,
          windowsVirtualKeyCode: keyCode,
        });
      }
      expect(listed()).toEqual(before);
      expect(chosen()).toBe(before[0]?.[0]);
      await cdp().send("Input.insertText", { text: "產" });
      await expect.poll(listed).toEqual([
        ["產品規劃", "工作"],
        ["產品會議", "工作/會議"],
      ]);
      await expect.element(switcher()).toBeVisible();
      expect(addressOf(router)).toBe("/");
    },
  );
});

describe("the notes opened last, with nothing typed", () => {
  /** Opens the note named `name` from the file tree, and waits for its text in the editor. */
  const openFromTree = async (name: string, text: string) => {
    await userEvent.click(row(name));
    await expect.poll(editorText).toBe(text);
  };

  test("lists them, the latest first, not the note open now; Enter goes back to the one before", async () => {
    const { router } = await renderApp("/n/工作/產品規劃.md", ready(notes()));
    await expect.poll(editorText).toBe("# 規劃\n");
    await openFromTree("想法.md", "# 想法\n");
    await openSwitcher();
    await userEvent.keyboard("寫作{Enter}");
    await expect.poll(editorText).toBe("# 寫作\n");
    await openSwitcher();
    await expect.poll(listed).toEqual([
      ["想法", "/"],
      ["產品規劃", "工作"],
    ]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/想法.md");
    await expect.poll(editorText).toBe("# 想法\n");
  });

  test("with only the note open now opened yet, lists the other notes by name, not it", async () => {
    await renderApp("/n/想法.md", ready(notes()));
    await expect.poll(editorText).toBe("# 想法\n");
    await openSwitcher();
    await expect.poll(listedNames).toHaveLength(4);
    expect(listedNames()).not.toContain("想法");
  });

  // Ten notes opened by clicking each in the file tree and waiting for it to
  // load, one call to the browser each (see ONE_CALL_AT_A_TIME_TIMEOUT_MS);
  // fewer than ten would not reach the limit, as the open note is not listed.
  test(
    "lists 8 at most",
    async ({ signal }) => {
      const files: Record<string, string> = {};
      for (let index = 1; index <= 10; index++) files[`筆記${index}.md`] = `# ${index}\n`;
      await renderApp("/", ready(createMemoryVault({ name: "筆記庫", files })));
      for (const index of whileRunning(signal, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])) {
        await openFromTree(`筆記${index}.md`, `# ${index}\n`);
      }
      await openSwitcher();
      await expect
        .poll(listedNames)
        .toEqual(Array.from({ length: 8 }, (_, index) => `筆記${9 - index}`));
    },
    ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  );

  test("are still there once the app is loaded again, and each vault has its own", async () => {
    await renderApp("/", ready(notes()));
    await openFromTree("寫作.md", "# 寫作\n");
    await openFromTree("想法.md", "# 想法\n");
    unmountApps();
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await expect.poll(listedNames).toEqual(["想法", "寫作"]);
    unmountApps();
    // Another vault with the same notes and one more: nothing opened there yet, so every note by name.
    const files = { "寫作.md": "", "想法.md": "", "a.md": "" };
    await renderApp("/", ready(createMemoryVault({ name: "另一個筆記庫", files })));
    await openSwitcher();
    await expect.poll(listedNames).toHaveLength(3);
    expect(listedNames()).toContain("a");
  });

  test("a note renamed in the file tree is listed under its new name", async () => {
    await renderApp("/", ready(notes()));
    await openFromTree("想法.md", "# 想法\n");
    await openFromTree("寫作.md", "# 寫作\n");
    await userEvent.click(row("想法.md"));
    await expect.poll(editorText).toBe("# 想法\n");
    await userEvent.keyboard("{F2}");
    await userEvent.keyboard("靈感{Enter}");
    await expect.element(row("靈感.md")).toBeVisible();
    await openFromTree("寫作.md", "# 寫作\n");
    await openSwitcher();
    await expect.poll(listedNames).toEqual(["靈感"]);
  });

  test("a note deleted outside Kushi is no longer listed once the vault is listed again, even if put back later", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await openFromTree("想法.md", "# 想法\n");
    await openSwitcher();
    await userEvent.keyboard("2026{Enter}");
    await expect.poll(editorText).toBe("# 散步\n");
    await openFromTree("寫作.md", "# 寫作\n");
    vault.deleteOutside("想法.md");
    window.dispatchEvent(new FocusEvent("focus"));
    await expect.poll(() => row("想法.md").query()).toBeNull();
    vault.writeOutside("想法.md", "# 想法\n");
    window.dispatchEvent(new FocusEvent("focus"));
    await expect.element(row("想法.md")).toBeVisible();
    await openSwitcher();
    await expect.poll(listed).toEqual([["2026-12-10", "日記"]]);
  });
});
