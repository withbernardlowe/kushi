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
    const view = mount("寫到[[精妙");
    await placeCaret(view, 0, 6);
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
      await expect.poll(() => shown(view)).toHaveLength(0);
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
    const view = mount("前面 [[想\n下一行");
    await placeCaret(view, 0, 6);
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
    const view = mount("第一行\n[[\n第三行");
    await placeCaret(view, 1, 0);
    const before = measureLayout(view.element);
    await placeCaret(view, 1, 2);
    await expect.poll(() => shown(view)).toHaveLength(VAULT.length);
    expect(measureLayout(view.element)).toEqual(before);
    const line = lineAt(view, 1).getBoundingClientRect();
    const box = list()?.getBoundingClientRect();
    expect(box?.top).toBeGreaterThanOrEqual(line?.bottom ?? Infinity);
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
