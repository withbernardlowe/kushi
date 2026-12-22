import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { NoteTooLarge, VaultAccessFailed, type VaultEntry } from "@kushi/core/core/vault/index.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import {
  askToDelete,
  deleteEntry,
  dialog,
  dialogButton,
  focusedRow,
  pressDelete,
} from "./delete-testing.ts";
import { addressOf, paletteRows, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

/** The files of 專案 go in this order: 咖啡豆.png, 第一版, 計畫. */
const notes = () =>
  createMemoryVault({
    name: "筆記庫",
    files: {
      "想法.md": "見 [[計畫]]\n",
      "專案/計畫.md": "# 計畫\r\n沒有結尾換行",
      "專案/附件/咖啡豆.png": PICTURE,
      "專案/草稿/第一版.md": "[[計畫]] ![[咖啡豆.png]]\n",
      "專案二/別的.md": "# 別的\n",
    },
    folders: ["專案/空的/更裡面"],
  });

/** Every folder and file `vault` lists, folders ending in `/`, sorted. */
const paths = async (vault: MemoryVault): Promise<string[]> => {
  const listed = await vault.listTree();
  if (listed._tag === "Err") return panic("a memory vault lists", listed.error);
  const flatten = (entries: readonly VaultEntry[]): string[] =>
    entries.flatMap((entry) =>
      entry.kind === "folder" ? [`${entry.path}/`, ...flatten(entry.children)] : [entry.path],
    );
  return flatten(listed.value).toSorted();
};

/** What is left of the vault of `notes` with 專案 gone. */
const WITHOUT_PROJECT = ["專案二/", "專案二/別的.md", "想法.md"].toSorted();

/** `vault`, running `act` as another app would, just before the file at `path` is moved. */
const beforeMoving = (vault: MemoryVault, path: string, act: () => void): MemoryVault => {
  let done = false;
  return {
    ...vault,
    moveFile: (from, to, expected) => {
      if (from === path && !done) {
        done = true;
        act();
      }
      return vault.moveFile(from, to, expected);
    },
  };
};

const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const linksText = () => dialog().getByRole("status").query()?.textContent ?? "";
const listedLinks = () =>
  Array.from(document.querySelectorAll("dialog [role=status] li"), (item) => item.textContent);
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice-text"), (text) => text.textContent).join("");

describe("asking before a folder is deleted", () => {
  test.each([
    ["刪除 in its menu", () => askToDelete("專案")],
    [
      "Delete, or ⌘⌫ on Apple platforms,",
      async () => {
        await expect.element(row("專案")).toBeVisible();
        row("專案").element().focus();
        await pressDelete();
      },
    ],
  ])("%s asks, counting every file in it; 取消 changes nothing", async (_, ask) => {
    const vault = notes();
    const before = await paths(vault);
    await renderApp("/", ready(vault));
    await ask();
    await expect
      .element(page.getByRole("dialog", { name: "刪除目錄「專案」和裡面的 3 個檔案？" }))
      .toBeVisible();
    await expect.element(dialog()).toHaveAccessibleDescription(/^會移到筆記庫的 \.trash 目錄。/u);
    await userEvent.click(dialogButton("取消"));
    await expect.poll(focusedRow).toBe("專案");
    expect(await paths(vault)).toEqual(before);
  });

  test("only the notes outside it that link into it are listed", async () => {
    await renderApp("/", ready(notes()));
    await askToDelete("專案");
    await expect.poll(linksText).toContain("目錄外有 1 篇筆記連到裡面的檔案：");
    expect(listedLinks()).toEqual(["想法"]);
  });

  test("with none outside it, no warning is shown", async () => {
    await renderApp("/", ready(notes()));
    await askToDelete("專案二");
    await expect.element(dialogButton("刪除")).toBeEnabled();
    expect(linksText()).toBe("目錄外沒有筆記連到裡面的檔案。");
    expect(document.querySelector(".dialog-warning")).toBeNull();
  });

  test("the title keeps the count it opened with when the vault is listed again", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await askToDelete("專案");
    vault.writeOutside("專案/新的.md", "");
    vault.writeOutside("另一篇.md", "");
    window.dispatchEvent(new Event("focus"));
    await expect.poll(() => document.querySelector("[data-entry-path='另一篇.md']")).not.toBeNull();
    await expect
      .element(page.getByRole("dialog", { name: "刪除目錄「專案」和裡面的 3 個檔案？" }))
      .toBeVisible();
  });
});

describe("deleting a folder", () => {
  test("moves its files into .trash/ as they are, at their paths, and removes it, empty folders too", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("專案"));
    await expect.element(row("計畫.md")).toBeVisible();
    await deleteEntry("專案");
    await expect.poll(noticeText).toBe("已把「專案」移到 .trash。");
    expect(await paths(vault)).toEqual(WITHOUT_PROJECT);
    expect(vault.textOf(".trash/專案/計畫.md")).toBe("# 計畫\r\n沒有結尾換行");
    expect(vault.textOf(".trash/專案/草稿/第一版.md")).toBe("[[計畫]] ![[咖啡豆.png]]\n");
    const picture = await vault.readBytes(notePath(".trash/專案/附件/咖啡豆.png"));
    expect(picture._tag === "Ok" && picture.value).toEqual(PICTURE);
    expect(vault.textOf("想法.md")).toBe("見 [[計畫]]\n");
    // Focus goes past the rows that were in it.
    await expect.poll(focusedRow).toBe("專案二");
    expect(row("專案").query()).toBeNull();
  });

  test("an empty one is removed, its title counting no files", async () => {
    const vault = createMemoryVault({ name: "筆記庫", files: {}, folders: ["空的/更裡面"] });
    await renderApp("/", ready(vault));
    await askToDelete("空的");
    await expect.element(page.getByRole("dialog", { name: "刪除目錄「空的」？" })).toBeVisible();
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(() => paths(vault)).toEqual([]);
  });

  test("a second folder of the same path gets 2 in the names already in .trash/", async () => {
    const vault = notes();
    vault.writeOutside(".trash/專案/計畫.md", "更早刪的");
    await renderApp("/", ready(vault));
    await deleteEntry("專案");
    await expect.poll(noticeText).toBe("已把「專案」移到 .trash。");
    expect(vault.textOf(".trash/專案/計畫.md")).toBe("更早刪的");
    expect(vault.textOf(".trash/專案/計畫 2.md")).toBe("# 計畫\r\n沒有結尾換行");
  });
});

describe("a folder changed outside Kushi", () => {
  test("files added while the dialog is open go too, those moved away are skipped", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await askToDelete("專案");
    vault.writeOutside("專案/新目錄/新的.md", "剛加的");
    vault.deleteOutside("專案/計畫.md");
    vault.writeOutside("計畫.md", "搬出來的");
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(noticeText).toBe("已把「專案」移到 .trash。");
    expect(await paths(vault)).toEqual([...WITHOUT_PROJECT, "計畫.md"].toSorted());
    expect(vault.textOf(".trash/專案/新目錄/新的.md")).toBe("剛加的");
    expect(vault.textOf(".trash/專案/計畫.md")).toBeUndefined();
  });

  test("a file moved away while the others go is skipped", async () => {
    const vault = notes();
    const changing = beforeMoving(vault, "專案/草稿/第一版.md", () =>
      vault.deleteOutside("專案/計畫.md"),
    );
    await renderApp("/", ready(changing));
    await deleteEntry("專案");
    await expect.poll(noticeText).toBe("已把「專案」移到 .trash。");
    expect(await paths(vault)).toEqual(WITHOUT_PROJECT);
  });

  test("the folder itself gone: nothing is deleted, and it says so", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await askToDelete("專案二");
    vault.deleteOutside("專案二/別的.md");
    vault.writeOutside("改名後/別的.md", "# 別的\n");
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(noticeText).toContain("「專案二」已經不在原來的位置，沒有刪除。");
    expect(vault.textOf("改名後/別的.md")).toBe("# 別的\n");
    await expect.element(row("改名後")).toBeVisible();
    expect(row("專案二").query()).toBeNull();
  });

  test("something put in it while it goes stays, and it says only part was deleted", async () => {
    const vault = notes();
    const changing = beforeMoving(vault, "專案/計畫.md", () =>
      vault.writeOutside("專案/草稿/剛放的.md", "剛放的"),
    );
    await renderApp("/", ready(changing));
    await deleteEntry("專案");
    await expect
      .poll(noticeText)
      .toContain("「專案」只刪了一部分：裡面還有 Kushi 沒列出或剛放進去的檔案。");
    expect(await paths(vault)).toEqual(
      [...WITHOUT_PROJECT, "專案/", "專案/草稿/", "專案/草稿/剛放的.md"].toSorted(),
    );
    expect(vault.textOf(".trash/專案/計畫.md")).toBe("# 計畫\r\n沒有結尾換行");
    expect(focusedRow()).toBe("專案");
  });

  test("a dot entry the tree does not show stays with its folder, and it says so, again too", async () => {
    const vault = notes();
    vault.writeOutside("專案二/.DS_Store", "");
    await renderApp("/", ready(vault));
    await deleteEntry("專案二");
    await expect
      .poll(noticeText)
      .toContain("「專案二」只刪了一部分：裡面還有 Kushi 沒列出或剛放進去的檔案。");
    expect(vault.textOf(".trash/專案二/別的.md")).toBe("# 別的\n");
    expect(vault.textOf("專案二/.DS_Store")).toBe("");
    // Nothing of it goes this time.
    await deleteEntry("專案二");
    await expect
      .poll(noticeText)
      .toContain("「專案二」沒有刪除：裡面還有 Kushi 沒列出或剛放進去的檔案。");
  });
});

describe("a folder's delete that fails", () => {
  /** `vault`, refusing to move the file at `path`. */
  const refusing = (vault: MemoryVault, path: string): MemoryVault => ({
    ...vault,
    moveFile: async (from, to, expected) =>
      from === path ? err(new VaultAccessFailed("refused")) : vault.moveFile(from, to, expected),
  });

  test("stops at the file refused and names it, those gone before staying in .trash/", async () => {
    const vault = notes();
    await renderApp("/", ready(refusing(vault, "專案/草稿/第一版.md")));
    await deleteEntry("專案");
    await expect.poll(noticeText).toContain("「專案」只刪了一部分：「第一版」刪不掉。");
    expect(vault.sizeOf(".trash/專案/附件/咖啡豆.png")).toBe(PICTURE.length);
    expect(vault.textOf("專案/草稿/第一版.md")).toBeDefined();
    expect(vault.textOf("專案/計畫.md")).toBe("# 計畫\r\n沒有結尾換行");
    expect(await paths(vault)).toContain("專案/空的/更裡面/");
  });

  test("at the first file, says nothing was deleted", async () => {
    const vault = notes();
    await renderApp("/", ready(refusing(vault, "專案/附件/咖啡豆.png")));
    await deleteEntry("專案");
    await expect.poll(noticeText).toContain("「專案」沒有刪除：「咖啡豆.png」刪不掉。");
  });

  test("a vault that cannot be listed deletes nothing", async () => {
    const vault = notes();
    let refuse = false;
    const unlisted: MemoryVault = {
      ...vault,
      listTree: async () =>
        refuse ? err(new VaultAccessFailed("refused")) : await vault.listTree(),
    };
    await renderApp("/", ready(unlisted));
    await askToDelete("專案");
    refuse = true;
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(noticeText).toContain("「專案」沒有刪除。");
    expect(vault.textOf("專案/計畫.md")).toBeDefined();
  });
});

describe("deleting the folder the open note is in", () => {
  /** Opens 專案/計畫.md and types at its start, with nothing written yet. */
  const typeInOpenNote = async (vault: MemoryVault) => {
    const app = await renderApp("/n/專案/計畫.md", ready(vault), { clock: createManualClock() });
    await expect.poll(editorText).toContain("# 計畫");
    await userEvent.click(document.querySelector(".kushi-editor-text") ?? panic("no editor"));
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(editorText).toContain("# 新計畫");
    return app;
  };

  test("saves it first, and leaves the main area empty, its notes not in the recent notes", async () => {
    const vault = notes();
    const { router } = await typeInOpenNote(vault);
    await deleteEntry("專案");
    await expect.poll(noticeText).toBe("已把「專案」移到 .trash。");
    expect(vault.textOf(".trash/專案/計畫.md")).toBe("# 新計畫\r\n沒有結尾換行");
    expect(await paths(vault)).toEqual(WITHOUT_PROJECT);
    await expect.poll(() => addressOf(router)).toBe("/");
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(page.getByRole("dialog", { name: "快速切換" })).toBeVisible();
    expect(paletteRows()).not.toContain("計畫");
  });

  test("with changes that cannot be saved, nothing in it is deleted, and it names the note", async () => {
    const vault = notes();
    const unwritable: MemoryVault = {
      ...vault,
      writeNote: async () => err(new VaultAccessFailed("refused")),
    };
    const { router } = await typeInOpenNote(unwritable);
    const before = await paths(vault);
    await deleteEntry("專案");
    await expect.poll(noticeText).toContain("「專案」沒有刪除：「計畫」還有沒存進去的修改。");
    expect(await paths(vault)).toEqual(before);
    expect(addressOf(router)).toBe("/n/專案/計畫.md");
    expect(editorText()).toContain("# 新計畫");
  });

  test("text typed in it while the folder goes is not lost: it stays open, and can be put back", async () => {
    const vault = notes();
    let type = async () => {};
    const typing: MemoryVault = {
      ...vault,
      moveFile: async (from, to, expected) => {
        if (from === "專案/計畫.md") await type();
        return vault.moveFile(from, to, expected);
      },
    };
    const { router } = await typeInOpenNote(typing);
    type = async () => {
      await userEvent.click(document.querySelector(".kushi-editor-text") ?? panic("no editor"));
      await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}更");
      await expect.poll(editorText).toContain("更");
    };
    await deleteEntry("專案");
    await expect.poll(noticeText).toContain("「計畫」已經不在原來的位置");
    await expect.poll(() => paths(vault)).toEqual(WITHOUT_PROJECT);
    expect(vault.textOf(".trash/專案/計畫.md")).toBe("# 新計畫\r\n沒有結尾換行");
    expect(addressOf(router)).toBe("/n/專案/計畫.md");
    await userEvent.click(page.getByRole("button", { name: "存回原處" }));
    await expect.poll(() => vault.textOf("專案/計畫.md")).toContain("更");
  });

  test("a note in it closed with changes over the size limit: nothing in it is deleted", async () => {
    const vault = notes();
    const limited: MemoryVault = {
      ...vault,
      writeNote: async (path) => err(new NoteTooLarge(path, 30)),
    };
    const { router } = await typeInOpenNote(limited);
    const before = await paths(vault);
    await userEvent.click(row("想法.md"));
    await expect.poll(() => addressOf(router)).toBe("/n/想法.md");
    await deleteEntry("專案");
    await expect.poll(noticeText).toContain("「專案」沒有刪除：「計畫」還有沒存進去的修改。");
    expect(await paths(vault)).toEqual(before);
  });

  test("the note itself moved away outside, the main area is empty all the same", async () => {
    const vault = notes();
    const { router } = await renderApp("/n/專案/計畫.md", ready(vault));
    await expect.poll(editorText).toContain("# 計畫");
    await askToDelete("專案");
    vault.deleteOutside("專案/計畫.md");
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(noticeText).toBe("已把「專案」移到 .trash。");
    await expect.poll(() => addressOf(router)).toBe("/");
  });

  test("a note open in another folder stays open", async () => {
    const { router } = await renderApp("/n/專案二/別的.md", ready(notes()));
    await expect.poll(editorText).toContain("# 別的");
    await deleteEntry("專案");
    await expect.poll(noticeText).toBe("已把「專案」移到 .trash。");
    expect(addressOf(router)).toBe("/n/專案二/別的.md");
  });
});
