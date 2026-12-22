import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { ChangedOutside, VaultAccessFailed } from "@kushi/core/core/vault/index.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

/** A row of the file tree, by its name. */
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });

const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");

/** `vault`, with each read of a note, from `hold` on, held until the test lets them all go. */
const withHeldReads = (vault: MemoryVault) => {
  const held: (() => void)[] = [];
  let holding = false;
  const heldVault: MemoryVault = {
    ...vault,
    readNote: async (path) => {
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      return vault.readNote(path);
    },
  };
  return {
    vault: heldVault,
    hold: () => {
      holding = true;
    },
    heldReads: () => held.length,
    releaseReads: () => {
      holding = false;
      for (const release of held.splice(0)) release();
    },
  };
};

/** `vault`, with every write to a note of `paths` failing as if access were lost. */
const withFailingWrites = (vault: MemoryVault, paths: readonly string[]): MemoryVault => ({
  ...vault,
  writeNote: async (path, text, expected) =>
    paths.includes(path)
      ? err(new VaultAccessFailed(`cannot write ${path}`))
      : vault.writeNote(path, text, expected),
});

/** The note a notice offers to open, by its name. */
const noticeNote = (name: string) =>
  page.getByRole("status").getByRole("button", { name, exact: true });

const links = () =>
  createMemoryVault({
    name: "筆記庫",
    files: {
      "想法.md": "# 想法\n",
      "日記/週一.md": "今天的[[想法|點子]]，見 [[想法#第一節]]。\r\n",
      "日記/週二.md": "﻿沒有連結。\n",
      "寫作.md": "```\n[[想法]]\n```\n![[想法]] 和 [[寫作]]\n",
      "附件/咖啡豆.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    },
  });

describe("renaming a file rewrites the links to it", () => {
  test("in every other note, keeping what they show and every other byte, and says how many notes changed", async () => {
    const vault = links();
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect
      .poll(() => vault.textOf("日記/週一.md"))
      .toBe("今天的[[靈感|點子]]，見 [[靈感#第一節]]。\r\n");
    expect(vault.textOf("寫作.md")).toBe("```\n[[想法]]\n```\n![[靈感]] 和 [[寫作]]\n");
    expect(vault.textOf("日記/週二.md")).toBe("﻿沒有連結。\n");
    await expect.poll(noticeText).toBe("更新了 2 篇筆記的連結。");
  });

  test("an image embed is rewritten with its size", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: {
        "寫作.md": "![[咖啡豆.png|300]]\n",
        "附件/咖啡豆.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      },
    });
    await renderApp("/", ready(vault));
    await userEvent.click(row("附件"));
    await userEvent.click(row("咖啡豆.png"), { button: "right", force: true });
    await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
    await userEvent.keyboard("咖啡杯{Enter}");
    await expect.poll(() => vault.textOf("寫作.md")).toBe("![[咖啡杯.png|300]]\n");
  });

  test("in a note mixing every way of writing a link, each in its own style", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: {
        "筆記/想法.md": "# 想法\n",
        "日記/混合.md": [
          "﻿[[想法]] [[筆記/想法#節|那節]] [[../筆記/想法]] \r\n",
          '[文字](../筆記/想法.md "標題") [x](<筆記/想法.md>) ![說明](%E7%AD%86%E8%A8%98/%E6%83%B3%E6%B3%95.md)\r\n',
          "`[[想法]]` [網](https://example.com/筆記/想法.md)\r\n",
        ].join(""),
      },
    });
    await renderApp("/", ready(vault));
    await userEvent.click(row("筆記"));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect
      .poll(() => vault.textOf("日記/混合.md"))
      .toBe(
        [
          "﻿[[靈感]] [[筆記/靈感#節|那節]] [[../筆記/靈感]] \r\n",
          '[文字](../筆記/靈感.md "標題") [x](<筆記/靈感.md>) ![說明](%E7%AD%86%E8%A8%98/%E9%9D%88%E6%84%9F.md)\r\n',
          "`[[想法]]` [網](https://example.com/筆記/想法.md)\r\n",
        ].join(""),
      );
  });

  test("shows how far it is while it reads the notes", async () => {
    const { vault, hold, heldReads, releaseReads } = withHeldReads(links());
    await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    hold();
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(heldReads).toBe(4);
    expect(noticeText()).toBe("正在檢查連結 0/4");
    releaseReads();
    await expect.poll(noticeText).toBe("更新了 2 篇筆記的連結。");
    expect(vault.textOf("日記/週一.md")).toContain("[[靈感|點子]]");
  });

  test("goes on showing how far it is while it writes the rewrites", async () => {
    const vault = links();
    const held: (() => void)[] = [];
    const heldWrites: MemoryVault = {
      ...vault,
      writeNote: async (path, text, expected) => {
        await new Promise<void>((resolve) => held.push(resolve));
        return vault.writeNote(path, text, expected);
      },
    };
    await renderApp("/", ready(heldWrites));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(() => held.length).toBe(1);
    expect(noticeText()).toBe("正在更新連結 0/2");
    held.splice(0).forEach((release) => release());
    await expect.poll(() => held.length).toBe(1);
    expect(noticeText()).toBe("正在更新連結 1/2");
    held.splice(0).forEach((release) => release());
    await expect.poll(noticeText).toBe("更新了 2 篇筆記的連結。");
  });

  test("a rename no link points to changes no note and says no link needed updating", async () => {
    const vault = links();
    const before = vault.versionOf("日記/週一.md") ?? panic("no note");
    await renderApp("/", ready(vault));
    await userEvent.click(row("日記"));
    await userEvent.click(row("週二.md"));
    await userEvent.keyboard("{F2}週三{Enter}");
    await expect.element(row("週三.md")).toBeVisible();
    await expect.poll(noticeText).toBe("沒有需要更新的連結。");
    expect(vault.versionOf("日記/週一.md")).toEqual(before);
  });

  test("a move that fails rewrites no link", async () => {
    const vault = links();
    await renderApp("/", ready(vault));
    vault.failWrites(true);
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(noticeText).toContain("「想法」沒有改名。");
    expect(noticeText()).not.toContain("更新");
    vault.failWrites(false);
    expect(vault.textOf("日記/週一.md")).toBe("今天的[[想法|點子]]，見 [[想法#第一節]]。\r\n");
  });

  test("a note changed outside before its rewrite is written keeps that change and gets its links, without a conflict copy", async () => {
    const vault = links();
    await renderApp("/", ready(vault));
    vault.changeBeforeNextWrite(
      "日記/週一.md",
      "外面加的一行。\n今天的[[想法|點子]]，見 [[想法#第一節]]。\r\n",
    );
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(noticeText).toBe("更新了 2 篇筆記的連結。");
    expect(vault.textOf("日記/週一.md")).toBe(
      "外面加的一行。\n今天的[[靈感|點子]]，見 [[靈感#第一節]]。\r\n",
    );
    await userEvent.click(row("日記"));
    expect(
      Array.from(document.querySelectorAll('[role="treeitem"]'), (item) => item.textContent),
    ).not.toContainEqual(expect.stringContaining("衝突"));
  });

  test("notes whose rewrite cannot be written are listed in a notice, each opening its note", async () => {
    const vault = withFailingWrites(links(), ["日記/週一.md", "寫作.md"]);
    const { router } = await renderApp("/", ready(vault));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(noticeText).toContain("這 2 篇筆記的連結沒有更新");
    await expect.element(noticeNote("日記/週一")).toBeVisible();
    await expect.element(noticeNote("寫作")).toBeVisible();
    await expect.element(row("靈感.md")).toBeVisible();
    await userEvent.click(noticeNote("日記/週一"));
    await expect.poll(() => addressOf(router)).toBe("/n/日記/週一.md");
    expect(noticeText()).toContain("這 2 篇筆記的連結沒有更新");
  });

  test("a note that cannot be read is listed with those whose links were not updated", async () => {
    const vault = links();
    const unreadable: MemoryVault = {
      ...vault,
      readNote: async (path) =>
        path === "寫作.md" ? err(new VaultAccessFailed("cannot read")) : vault.readNote(path),
    };
    await renderApp("/", ready(unreadable));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(noticeText).toContain("更新了 1 篇筆記的連結，這 1 篇筆記的連結沒有更新");
    await expect.element(noticeNote("寫作")).toBeVisible();
  });

  test("a note that keeps changing outside is given up on after a few tries, and listed", async () => {
    const vault = links();
    let tries = 0;
    const alwaysChanged: MemoryVault = {
      ...vault,
      writeNote: async (path, text, expected) => {
        if (path !== "寫作.md") return vault.writeNote(path, text, expected);
        tries += 1;
        return err(new ChangedOutside(path));
      },
    };
    await renderApp("/", ready(alwaysChanged));
    await userEvent.click(row("想法.md"));
    await userEvent.keyboard("{F2}靈感{Enter}");
    await expect.poll(noticeText).toContain("這 1 篇筆記的連結沒有更新");
    await expect.element(noticeNote("寫作")).toBeVisible();
    expect(tries).toBe(3);
    expect(vault.textOf("寫作.md")).toBe("```\n[[想法]]\n```\n![[想法]] 和 [[寫作]]\n");
  });
});

describe("renaming a file rewrites the links in the open note through the editor", () => {
  const editorText = () =>
    Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
  const editor = () =>
    document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
  const undoKeys = "{ControlOrMeta>}z{/ControlOrMeta}";

  /** Opens 寫作.md, which links to 想法, and types 新 at its start, not yet written. */
  const typedInOpenNote = async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "想法.md": "# 想法\n", "寫作.md": "見 [[想法]]。\n" },
    });
    const clock = createManualClock();
    await renderApp("/n/寫作.md", ready(vault), { clock });
    await expect.poll(editorText).toBe("見 [[想法]]。\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(editorText).toBe("新見 [[想法]]。\n");
    return { vault, clock };
  };

  const renameIdea = async () => {
    await userEvent.click(row("想法.md"), { button: "right", force: true });
    await userEvent.click(page.getByRole("menuitem", { name: /改名/ }));
    await userEvent.keyboard("新的靈感{Enter}");
    await expect.poll(noticeText).toBe("更新了 1 篇筆記的連結。");
  };

  test("keeps what was typed, saves both together and keeps no conflict copy", async () => {
    const { vault, clock } = await typedInOpenNote();
    await renameIdea();
    await expect.poll(editorText).toBe("新見 [[新的靈感]]。\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}再");
    await expect.poll(editorText).toBe("再新見 [[新的靈感]]。\n");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("寫作.md")).toBe("再新見 [[新的靈感]]。\n");
    expect(noticeText()).not.toContain("另存成");
    const tree = await vault.listTree();
    expect(tree._tag === "Ok" && tree.value.map((entry) => entry.name).toSorted()).toEqual([
      "寫作.md",
      "新的靈感.md",
    ]);
  });

  test("moving the open note itself: what is typed while the notes are read goes to its new path, its links rewritten, with no conflict copy", async () => {
    const { vault, hold, heldReads, releaseReads } = withHeldReads(
      createMemoryVault({
        name: "筆記庫",
        files: { "想法.md": "# 想法\n", "日記/寫作.md": "見 [想法](../想法.md)。\n" },
      }),
    );
    const clock = createManualClock();
    const { router } = await renderApp("/n/日記/寫作.md", ready(vault), { clock });
    await expect.poll(editorText).toBe("見 [想法](../想法.md)。\n");
    await userEvent.click(row("寫作.md"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
    hold();
    await userEvent.keyboard("/{Enter}");
    await expect.poll(heldReads).toBe(2);
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}先");
    // Written while the notes are read: to the path the note is still at.
    clock.advance(1000);
    await expect.poll(() => vault.textOf("日記/寫作.md")).toBe("先見 [想法](../想法.md)。\n");
    await userEvent.keyboard("後");
    releaseReads();
    await expect.poll(() => addressOf(router)).toBe("/n/寫作.md");
    await expect.poll(() => vault.textOf("寫作.md")).toBe("先後見 [想法](./想法.md)。\n");
    await expect.poll(editorText).toBe("先後見 [想法](./想法.md)。\n");
    expect(vault.textOf("日記/寫作.md")).toBeUndefined();
    expect(noticeText()).not.toContain("位置");
    const tree = await vault.listTree();
    expect(tree._tag === "Ok" && tree.value.map((entry) => entry.name).toSorted()).toEqual([
      "寫作.md",
      "想法.md",
      "日記",
    ]);
  });

  test("one undo takes back the rewrite, the next what was typed", async () => {
    await typedInOpenNote();
    await renameIdea();
    await expect.poll(editorText).toBe("新見 [[新的靈感]]。\n");
    await userEvent.click(editor());
    await userEvent.keyboard(undoKeys);
    await expect.poll(editorText).toBe("新見 [[想法]]。\n");
    await userEvent.keyboard(undoKeys);
    await expect.poll(editorText).toBe("見 [[想法]]。\n");
  });
});
