import { afterEach, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { vaultFilesOf, type VaultFiles } from "@kushi/core/core/links/index.ts";
import { childPath, type VaultEntry } from "@kushi/core/core/vault/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import type { EditorView, LinkFiles } from "./index.ts";
import { type CandidateSnapshot, snapshotOf } from "./snapshot.ts";
import {
  inChromium,
  lineAt,
  measureLayout,
  mountForTest,
  mouse,
  placeCaret,
  unmountAll,
} from "./testing.ts";

afterEach(unmountAll);

const file = (path: string): VaultEntry => ({
  kind: "file",
  name: path.split("/").at(-1) ?? path,
  path: childPath(undefined, path),
});

/** A vault's files the test can change, as the app's listing would. */
const filesOf = (initial: VaultFiles | undefined) => {
  let current = initial;
  const listeners = new Set<() => void>();
  const files: LinkFiles = {
    current: () => current,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    files,
    list: (paths: readonly string[]) => {
      current = vaultFilesOf(paths.map(file));
      for (const listener of listeners) listener();
    },
  };
};

const VAULT = ["中文輸入法的精妙奧義.md", "想法.md", "aaa.jpeg", "Kushi 設計.md", "散步.md"];

const mount = (text: string, paths: readonly string[] | undefined = VAULT): EditorView =>
  mountForTest(text, {
    linkFiles: filesOf(paths === undefined ? undefined : vaultFilesOf(paths.map(file))).files,
  });

/** The open link suggestions' element, for how they look; null when they are closed. */
const list = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(".kushi-link-suggestions:popover-open");

const suggestionsOf = (view: EditorView) => snapshotOf(view).linkSuggestions;

/** Whether the link suggestions are open. */
const isOpen = (view: EditorView): boolean => suggestionsOf(view).open;

/** A candidate as its option reads: its name, then its folder if shown. */
const labelOf = ({ name, folder }: CandidateSnapshot): string => name + (folder ?? "");

/** What the open link suggestions list, top to bottom; empty when they are closed. */
const shown = (view: EditorView): string[] => {
  const suggestions = suggestionsOf(view);
  return suggestions.open ? suggestions.candidates.map(labelOf) : [];
};

const chosen = (view: EditorView): string | undefined => {
  const suggestions = suggestionsOf(view);
  if (!suggestions.open || suggestions.chosen === undefined) return undefined;
  const candidate = suggestions.candidates[suggestions.chosen];
  return candidate === undefined ? undefined : labelOf(candidate);
};

/** The status the open link suggestions show instead of candidates, if any. */
const statusOf = (view: EditorView): string | undefined => {
  const suggestions = suggestionsOf(view);
  return suggestions.open ? suggestions.status : undefined;
};

/** `element`'s text, each bold run of it in brackets. */
const boldIn = (element: Element | null | undefined): string => {
  let text = "";
  let bold = false;
  const walker = document.createTreeWalker(
    element ?? document.createElement("div"),
    NodeFilter.SHOW_TEXT,
  );
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const weight =
      node.parentElement === null ? "" : getComputedStyle(node.parentElement).fontWeight;
    if ((weight === "600") !== bold) text += bold ? "]" : "[";
    bold = weight === "600";
    text += node.textContent;
  }
  return bold ? `${text}]` : text;
};

/** What the open link suggestions list, each as its name and its folder, what matched in brackets. */
const shownBold = (): string[][] =>
  Array.from(list()?.querySelectorAll("[role=option]") ?? [], (option) => [
    boldIn(option.querySelector(".kushi-link-suggestions-name")),
    boldIn(option.querySelector(".kushi-link-suggestions-folder")),
  ]);

/** Types `[[` (userEvent writes a literal `[` as `[[`). */
const OPEN = "[[[[";

describe("link suggestions", () => {
  test("typing [[ lists the vault's files at once, in natural order", async () => {
    const view = mount("");
    await userEvent.keyboard(OPEN);
    await expect
      .poll(() => shown(view))
      .toEqual(["中文輸入法的精妙奧義", "散步", "想法", "aaa.jpeg", "Kushi 設計"]);
    expect(view.text()).toBe("[[");
  });

  test("typing ![[ lists them too", async () => {
    const view = mount("");
    await userEvent.keyboard(`!${OPEN}`);
    await expect.poll(() => shown(view)).toHaveLength(VAULT.length);
  });

  test("what is typed after [[ narrows the list to names holding it", async () => {
    const view = mount("寫到");
    await placeCaret(view, 0, 2);
    await userEvent.keyboard(`${OPEN}精妙`);
    await expect.poll(() => shown(view)).toEqual(["中文輸入法的精妙奧義"]);
    await userEvent.keyboard("k");
    await expect.poll(() => shown(view)).toEqual([]);
  });

  test("English names match whatever the case", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}kushi`);
    await expect.poll(() => shown(view)).toEqual(["Kushi 設計"]);
  });

  test("the first suggestion is chosen; ↑↓ move the choice, not the caret", async () => {
    const view = mount("");
    await userEvent.keyboard(OPEN);
    await expect.poll(() => chosen(view)).toBe("中文輸入法的精妙奧義");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(chosen(view)).toBe("想法");
    await userEvent.keyboard("{ArrowUp}");
    expect(chosen(view)).toBe("散步");
    expect(view.state().selection).toEqual(caret(0, 2));
  });

  test("Enter writes the chosen note's name, closes the link and puts the caret after ]]", async () => {
    const view = mount("");
    await userEvent.keyboard(`前${OPEN}想`);
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.text()).toBe("前[[想法]]");
    expect(view.state().selection).toEqual(caret(0, 7));
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });

  test("Tab picks too; a file other than a note keeps its extension", async () => {
    const view = mount("");
    await userEvent.keyboard(`!${OPEN}aaa`);
    await expect.poll(() => shown(view)).toEqual(["aaa.jpeg"]);
    await userEvent.keyboard("{Tab}");
    await view.settled();
    expect(view.text()).toBe("![[aaa.jpeg]]");
    expect(view.state().selection).toEqual(caret(0, 13));
  });

  describe("a name several files share", () => {
    const SHARED = ["2026/想法.md", "想法.md", "2025/想法.md", "散步.md", "日記/散步/想法.md"];

    /** The folder each listed option shows, top to bottom; "" when it shows none. */
    const folders = (view: EditorView): string[] => {
      const suggestions = suggestionsOf(view);
      return suggestions.open ? suggestions.candidates.map(({ folder }) => folder ?? "") : [];
    };

    test("each file sharing it shows its folder; a name no other file has shows none", async () => {
      const view = mount("", SHARED);
      await userEvent.keyboard(OPEN);
      await expect.poll(() => folders(view)).toEqual(["", "2025", "2026", "日記/散步", "/"]);
      expect(shown(view)).toEqual(["散步", "想法2025", "想法2026", "想法日記/散步", "想法/"]);
    });

    test("picking one writes its whole path, as Obsidian does", async () => {
      const view = mount("", SHARED);
      await userEvent.keyboard(`${OPEN}想`);
      await expect.poll(() => folders(view)).toContain("2025");
      const index = folders(view).indexOf("日記/散步");
      for (let step = 0; step < index; step++) await userEvent.keyboard("{ArrowDown}");
      await userEvent.keyboard("{Enter}");
      await view.settled();
      expect(view.text()).toBe("[[日記/散步/想法]]");
    });

    test("picking in an alias'd link replaces only the name and keeps the alias", async () => {
      const view = mount("[[舊|別名]] 後", SHARED);
      await placeCaret(view, 0, 3);
      await userEvent.keyboard("{Backspace}想");
      await expect.poll(() => folders(view)).toContain("2026");
      const index = folders(view).indexOf("2026");
      for (let step = 0; step < index; step++) await userEvent.keyboard("{ArrowDown}");
      await userEvent.keyboard("{Enter}");
      await view.settled();
      expect(view.text()).toBe("[[2026/想法|別名]] 後");
    });
  });

  describe("what matched is bold", () => {
    test("in the name, as written, whatever its case", async () => {
      mount("");
      await userEvent.keyboard(`${OPEN}kushi`);
      await expect.poll(shownBold).toEqual([["[Kushi] 設計", ""]]);
    });

    test("across a file's extension", async () => {
      mount("");
      await userEvent.keyboard(`${OPEN}a.j`);
      await expect.poll(shownBold).toEqual([["aa[a.j]peg", ""]]);
    });

    test("in the folder shown for a name several files share", async () => {
      mount("", ["2026/想法.md", "想法.md", "日記/散步/想法.md"]);
      await userEvent.keyboard(`${OPEN}散步 想法`);
      await expect.poll(shownBold).toEqual([["[想法]", "日記/[散步]"]]);
    });

    test("nothing typed: nothing bold", async () => {
      mount("", ["想法.md"]);
      await userEvent.keyboard(OPEN);
      await expect.poll(shownBold).toEqual([["想法", ""]]);
    });
  });

  test("one undo goes back to what was typed before picking", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}想`);
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.text()).toBe("[[想法]]");
    await userEvent.keyboard("{Control>}z{/Control}");
    await view.settled();
    expect(view.text()).toBe("[[想");
  });

  test("Esc closes the list and keeps what was typed; Enter then starts a new line", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}想`);
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    await userEvent.keyboard("{Escape}");
    await view.settled();
    expect(isOpen(view)).toBe(false);
    expect(view.text()).toBe("[[想");
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.text()).toBe("[[想\n");
  });

  test.each([
    { typed: "]]]]", why: "]]" },
    { typed: "#", why: "#" },
    { typed: "|", why: "|" },
  ])("typing $why closes the list", async ({ typed }) => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}想`);
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    await userEvent.keyboard(typed);
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });

  test("moving the caret out of the [[… closes the list", async () => {
    const view = mount("前面 [[\n下一行");
    await placeCaret(view, 0, 5);
    await userEvent.keyboard("想");
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    await placeCaret(view, 1, 1);
    await view.settled();
    expect(isOpen(view)).toBe(false);
    await placeCaret(view, 0, 1);
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });

  test("says when nothing matches", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}xyz`);
    await expect.poll(() => statusOf(view)).toBe("沒有相符的檔案");
    expect(shown(view)).toEqual([]);
  });

  test("says the files are still being listed, and lists them once they are", async () => {
    const vault = filesOf(undefined);
    const view = mountForTest("", { linkFiles: vault.files });
    await userEvent.keyboard(OPEN);
    await expect.poll(() => statusOf(view)).toBe("正在列出檔案…");
    vault.list(["散步.md"]);
    await expect.poll(() => shown(view)).toEqual(["散步"]);
  });

  test("an editor given no files opens no list", async () => {
    const view = mountForTest("");
    await userEvent.keyboard(OPEN);
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });

  test("floats below the caret without moving the note's text", async () => {
    const view = mount("第一行\n\n第三行");
    await placeCaret(view, 1, 0);
    await userEvent.keyboard(OPEN);
    await expect.poll(() => shown(view)).toHaveLength(VAULT.length);
    await view.settled();
    const open = measureLayout(view.element);
    const line = lineAt(view, 1).getBoundingClientRect();
    const box = list()?.getBoundingClientRect();
    expect(box?.top).toBeGreaterThanOrEqual(line.bottom);
    await userEvent.keyboard("{Escape}");
    await view.settled();
    expect(isOpen(view)).toBe(false);
    expect(measureLayout(view.element)).toEqual(open);
  });

  test("a selectionchange that changes nothing leaves the list as it is drawn", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}想`);
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    const option = list()?.querySelector("[role=option]");
    document.dispatchEvent(new Event("selectionchange"));
    await view.settled();
    expect(list()?.querySelector("[role=option]")).toBe(option);
  });
});

/** Moves the browser window away from the editor or back: it stays the active element. */
const switchWindow = (view: EditorView, to: "away" | "back") =>
  view.element.dispatchEvent(new FocusEvent(to === "away" ? "blur" : "focus"));

describe("moving the caret through a link opens no list", () => {
  test.each([
    { key: "ArrowDown", from: 0, to: 2 },
    { key: "ArrowUp", from: 2, to: 0 },
  ])("$key goes through it to the line beyond", async ({ key, from, to }) => {
    const view = mount("一二三四五\n[[想法想法]]\n一二三四五");
    await placeCaret(view, from, 3);
    await userEvent.keyboard(`{${key}}`);
    await view.settled();
    expect(view.state().selection.focus.line).toBe(1);
    expect(isOpen(view)).toBe(false);
    await userEvent.keyboard(`{${key}}`);
    await view.settled();
    expect(view.state().selection.focus.line).toBe(to);
    expect(view.text()).toBe("一二三四五\n[[想法想法]]\n一二三四五");
  });

  test("→ into it, then ↓ goes to the next line", async () => {
    const view = mount("[[想法]]\n下一行");
    await placeCaret(view, 0, 1);
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(0, 3));
    expect(isOpen(view)).toBe(false);
    await userEvent.keyboard("{ArrowDown}");
    await view.settled();
    expect(view.state().selection.focus.line).toBe(1);
  });

  test("Enter in its alias'd name starts a new line and keeps the name", async () => {
    const view = mount("[[想法|二]]");
    await placeCaret(view, 0, 4);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.text()).toBe("[[想法\n|二]]");
  });

  test("Tab in a list item indents it and keeps the name", async () => {
    const view = mount("- 一\n- [[想法|二]]");
    await placeCaret(view, 1, 6);
    await userEvent.keyboard("{Tab}");
    await view.settled();
    expect(view.text()).toMatch(/^- 一\n\s+- \[\[想法\|二\]\]$/);
    expect(isOpen(view)).toBe(false);
  });

  test("a click in it", async () => {
    const view = mount("[[想法想法想法]]\n下一行");
    await placeCaret(view, 0, 5);
    const at = getSelection()?.getRangeAt(0).getBoundingClientRect();
    await placeCaret(view, 1, 0);
    await mouse.click(at?.left ?? 0, (at?.top ?? 0) + (at?.height ?? 0) / 2);
    await expect.poll(() => view.state().selection.focus.line).toBe(0);
    await view.settled();
    const { column } = view.state().selection.focus;
    expect(column).toBeGreaterThan(2);
    expect(column).toBeLessThan(9);
    expect(isOpen(view)).toBe(false);
  });

  test("undo and redo that put it there", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}想`);
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    await userEvent.keyboard("{Control>}z{/Control}");
    await view.settled();
    expect(view.text()).toBe("[[想");
    expect(isOpen(view)).toBe(false);
    await userEvent.keyboard("{Control>}z{/Control}");
    await view.settled();
    expect(view.text()).toBe("");
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await view.settled();
    expect(view.text()).toBe("[[想");
    expect(isOpen(view)).toBe(false);
  });

  test("the files listed again with the caret in it", async () => {
    const vault = filesOf(vaultFilesOf(VAULT.map(file)));
    const view = mountForTest("[[想法]]", { linkFiles: vault.files });
    await placeCaret(view, 0, 3);
    vault.list([...VAULT, "新.md"]);
    expect(isOpen(view)).toBe(false);
  });
});

describe("typing in a link already written opens the list", () => {
  test.each([
    { how: "a character typed", keys: "法", text: "[[想法]]" },
    { how: "Backspace", keys: "{Backspace}", text: "[[]]" },
  ])("$how", async ({ keys, text }) => {
    const view = mount("[[想]]");
    await placeCaret(view, 0, 3);
    await userEvent.keyboard(keys);
    await expect.poll(() => isOpen(view)).toBe(true);
    await view.settled();
    expect(view.text()).toBe(text);
    expect(isOpen(view)).toBe(true);
  });

  test("Delete", async () => {
    const view = mount("[[想法]]");
    await placeCaret(view, 0, 3);
    await userEvent.keyboard("{Delete}");
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    expect(view.text()).toBe("[[想]]");
  });
});

describe("once the list is open", () => {
  test("← and → in the name keep it, listing what matches before the caret", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}想法`);
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await expect.poll(() => shown(view)).toHaveLength(VAULT.length);
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => shown(view)).toEqual(["想法"]);
  });

  test("leaving the name closes it, and coming back does not open it", async () => {
    const view = mount("");
    await userEvent.keyboard(OPEN);
    await expect.poll(() => isOpen(view)).toBe(true);
    await userEvent.keyboard("{ArrowLeft}");
    await view.settled();
    expect(isOpen(view)).toBe(false);
    await userEvent.keyboard("{ArrowRight}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(0, 2));
    expect(isOpen(view)).toBe(false);
  });

  test("moving into another link's name closes it", async () => {
    const view = mount("[[散步]]\n");
    await placeCaret(view, 1, 0);
    await userEvent.keyboard(`${OPEN}想`);
    await expect.poll(() => shown(view)).toEqual(["想法"]);
    await placeCaret(view, 0, 3);
    expect(isOpen(view)).toBe(false);
  });

  test("Esc keeps it closed while typing in that name; typing after leaving it opens it", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}{Escape}想`);
    await view.settled();
    expect(isOpen(view)).toBe(false);
    await placeCaret(view, 0, 0);
    await placeCaret(view, 0, 3);
    expect(isOpen(view)).toBe(false);
    await userEvent.keyboard("法");
    await expect.poll(() => shown(view)).toEqual(["想法"]);
  });
});

describe("switching to another window and back", () => {
  test("brings back the list open before, its choice kept", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}{ArrowDown}`);
    await expect.poll(() => chosen(view)).toBe("散步");
    switchWindow(view, "away");
    expect(isOpen(view)).toBe(false);
    switchWindow(view, "back");
    expect(chosen(view)).toBe("散步");
  });

  test("leaves the list closed when the caret is out of the name by then", async () => {
    const view = mount("");
    await userEvent.keyboard(OPEN);
    await expect.poll(() => isOpen(view)).toBe(true);
    switchWindow(view, "away");
    await placeCaret(view, 0, 0);
    switchWindow(view, "back");
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });

  test("a list opened by text that arrived while away can still be closed", async () => {
    const view = mount("");
    switchWindow(view, "away");
    await userEvent.keyboard(OPEN);
    await expect.poll(() => isOpen(view)).toBe(true);
    switchWindow(view, "back");
    await userEvent.keyboard("{Escape}");
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });

  test("moving the focus within Kushi is no such switch: the list stays closed", async () => {
    const view = mount("");
    await userEvent.keyboard(OPEN);
    await expect.poll(() => isOpen(view)).toBe(true);
    view.element.blur();
    expect(isOpen(view)).toBe(false);
    view.focus();
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });

  test("opens none when none was open", async () => {
    const view = mount("[[想法]]");
    await placeCaret(view, 0, 3);
    switchWindow(view, "away");
    switchWindow(view, "back");
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });

  test("opens none that Esc closed", async () => {
    const view = mount("");
    await userEvent.keyboard(`${OPEN}{Escape}`);
    switchWindow(view, "away");
    switchWindow(view, "back");
    await view.settled();
    expect(isOpen(view)).toBe(false);
  });
});

describe("in code no list opens", () => {
  test("typing [[ in a code block, then Enter, starts a new line", async () => {
    const view = mount("```\n\n```");
    await placeCaret(view, 1, 0);
    await userEvent.keyboard(OPEN);
    await view.settled();
    expect(isOpen(view)).toBe(false);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.text()).toBe("```\n[[\n\n```");
  });

  test("↓ goes through [[ in a code block", async () => {
    const view = mount("```\nif [[ a ]]\nfi\n```");
    await placeCaret(view, 1, 5);
    await userEvent.keyboard("{ArrowDown}");
    await view.settled();
    expect(view.state().selection.focus.line).toBe(2);
  });

  test("typing [[ in inline code", async () => {
    const view = mount("看 `a` 後");
    await placeCaret(view, 0, 4);
    await userEvent.keyboard(OPEN);
    await view.settled();
    expect(view.text()).toBe("看 `a[[` 後");
    expect(isOpen(view)).toBe(false);
  });
});

/** Shows `text` as the composition in progress, the way an IME does for each key. */
const compose = (text: string) =>
  cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

/** Ends the composition with `text`, as picking a candidate does. */
const commit = (text: string) => cdp().send("Input.insertText", { text });

/** Presses `key` while composing: a real IME swallows it, so the page sees keyCode 229. */
const pressDuringComposition = (key: "Enter" | "ArrowDown" | "ArrowUp") =>
  cdp().send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Process",
    code: key,
    windowsVirtualKeyCode: 229,
    nativeVirtualKeyCode: 229,
  });

describe.runIf(inChromium)("link suggestions while composing with an IME", () => {
  test("↑↓ and Enter go to the IME: the choice stays and nothing is picked", async () => {
    const view = mount("");
    await userEvent.keyboard(OPEN);
    await expect.poll(() => chosen(view)).toBe("中文輸入法的精妙奧義");
    await compose("ㄒ");
    await pressDuringComposition("ArrowDown");
    await pressDuringComposition("ArrowUp");
    await pressDuringComposition("ArrowDown");
    await compose("想");
    await pressDuringComposition("Enter");
    expect(chosen(view)).toBe("中文輸入法的精妙奧義");
    await commit("想");
    await view.settled();
    expect(view.text()).toBe("[[想");
    await expect.poll(() => shown(view)).toEqual(["想法"]);
  });
});

describe.runIf(inChromium)("link suggestions filter on what the IME commits", () => {
  const VAULT_WITH_精 = ["中文輸入法的精妙奧義.md", "精靈.md", "想法.md", "散步.md"];

  test("while ㄐㄧㄥ is composed the list stays; once 精 is committed it lists the names holding 精, the first chosen", async () => {
    const view = mount("", VAULT_WITH_精);
    await userEvent.keyboard(`${OPEN}{ArrowDown}`);
    await expect.poll(() => shown(view)).toHaveLength(4);
    const before = shown(view);
    const chosenBefore = chosen(view);
    expect(chosenBefore).toBe(before[1]);
    for (const text of ["ㄐ", "ㄐㄧ", "ㄐㄧㄥ"]) {
      await compose(text);
      expect(shown(view)).toEqual(before);
      expect(chosen(view)).toBe(chosenBefore);
    }
    await compose("精");
    expect(shown(view)).toEqual(before);
    await commit("精");
    await view.settled();
    expect(view.text()).toBe("[[精");
    await expect
      .poll(() => shown(view).toSorted())
      .toEqual(["中文輸入法的精妙奧義", "精靈"].toSorted());
    expect(chosen(view)).toBe(shown(view)[0]);
  });

  test("cancelling the composition brings back the list and the choice from before it", async () => {
    const view = mount("", VAULT_WITH_精);
    await userEvent.keyboard(`${OPEN}{ArrowDown}`);
    await expect.poll(() => shown(view)).toHaveLength(4);
    const before = shown(view);
    const chosenBefore = chosen(view);
    await compose("ㄐㄧㄥ");
    await compose("精");
    await compose(""); // Esc: the IME cancels the composition
    await view.settled();
    expect(view.text()).toBe("[[");
    await expect.poll(() => shown(view)).toEqual(before);
    expect(chosen(view)).toBe(chosenBefore);
    expect(view.state().selection).toEqual(caret(0, 2));
  });

  test("a second composition right after a commit filters again on its own commit", async () => {
    const view = mount("", VAULT_WITH_精);
    await userEvent.keyboard(OPEN);
    await view.settled();
    await compose("ㄐㄧㄥ");
    await commit("精");
    await expect.poll(() => shown(view)).toHaveLength(2);
    await compose("ㄇㄧㄠ");
    expect(shown(view)).toHaveLength(2);
    await commit("妙");
    await view.settled();
    expect(view.text()).toBe("[[精妙");
    await expect.poll(() => shown(view)).toEqual(["中文輸入法的精妙奧義"]);
    expect(chosen(view)).toBe("中文輸入法的精妙奧義");
  });

  test("in a link already written, the commit opens the list; a cancelled composition does not", async () => {
    const view = mount("[[想]]");
    await placeCaret(view, 0, 3);
    await compose("ㄈㄚ");
    expect(isOpen(view)).toBe(false);
    await compose("");
    await view.settled();
    expect(view.text()).toBe("[[想]]");
    expect(isOpen(view)).toBe(false);
    await compose("ㄈㄚˇ");
    expect(isOpen(view)).toBe(false);
    await commit("法");
    await view.settled();
    expect(view.text()).toBe("[[想法]]");
    await expect.poll(() => shown(view)).toEqual(["想法"]);
  });

  test("files listed again mid-composition wait for the commit", async () => {
    const vault = filesOf(vaultFilesOf(VAULT_WITH_精.map(file)));
    const view = mountForTest("", { linkFiles: vault.files });
    await userEvent.keyboard(OPEN);
    await expect.poll(() => shown(view)).toHaveLength(4);
    const before = shown(view);
    await compose("ㄐㄧㄥ");
    vault.list([...VAULT_WITH_精, "精神.md"]);
    expect(shown(view)).toEqual(before);
    await commit("精");
    await view.settled();
    expect(view.text()).toBe("[[精");
    await expect
      .poll(() => shown(view).toSorted())
      .toEqual(["中文輸入法的精妙奧義", "精神", "精靈"].toSorted());
  });
});
