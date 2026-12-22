import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { NoteTooLarge } from "@kushi/core/core/vault/index.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { platform } from "../editor/view/index.ts";
import {
  askToDelete,
  deleteEntry,
  deleteItem,
  dialog,
  dialogButton,
  focusedRow,
  openMenu,
  pressDelete,
} from "./delete-testing.ts";
import {
  addressOf,
  asksToConfirmLeaving,
  paletteRows,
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

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

const notes = () =>
  createMemoryVault({
    name: "筆記庫",
    files: {
      "想法.md": "# 想法\r\n沒有結尾換行",
      "讀書.md": "見 [[想法]] 和 [想法](想法.md)\n",
      "日記/散步.md": "# 散步\n",
      "附件/咖啡豆.png": PICTURE,
    },
  });

/** A row of the file tree, by its name. */
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const rowNames = () =>
  Array.from(document.querySelectorAll("[role=treeitem]"), (element) => element.textContent);
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");

describe("asking before a file is deleted", () => {
  test("刪除 is last in a file's menu, in the danger colour, and asks first", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await openMenu("想法.md");
    await expect.element(deleteItem()).toHaveAttribute("data-tone", "danger");
    expect(
      Array.from(document.querySelectorAll("[role=menuitem]"), (item) => item.textContent).at(-1),
    ).toBe(platform() === "apple" ? "刪除⌘⌫" : "刪除Delete");
    await userEvent.click(deleteItem());
    await expect.element(page.getByRole("dialog", { name: "刪除「想法」？" })).toBeVisible();
    await expect.element(dialog()).toHaveAccessibleDescription("會移到筆記庫的 .trash 目錄。");
    expect(vault.textOf("想法.md")).toBe("# 想法\r\n沒有結尾換行");
  });

  test("Delete, or ⌘⌫ on Apple platforms, asks about the focused file", async () => {
    await renderApp("/", ready(notes()));
    await expect.element(row("想法.md")).toBeVisible();
    row("想法.md").element().focus();
    await pressDelete();
    await expect.element(page.getByRole("dialog", { name: "刪除「想法」？" })).toBeVisible();
  });

  test.each([
    ["Esc", () => userEvent.keyboard("{Escape}")],
    ["取消", () => userEvent.click(dialogButton("取消"))],
  ])("%s changes nothing, focus back on the row", async (_, close) => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await askToDelete("想法.md");
    await close();
    await expect.poll(() => dialog().query()).toBeNull();
    await expect.poll(focusedRow).toBe("想法.md");
    expect(vault.textOf("想法.md")).toBe("# 想法\r\n沒有結尾換行");
    expect(vault.textOf(".trash/想法.md")).toBeUndefined();
    expect(noticeText()).toBe("");
  });
});

describe("deleting a file", () => {
  test("moves it into .trash/ as it is, off the tree, links to it left alone, and says so", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await deleteEntry("想法.md");
    await expect.poll(noticeText).toBe("已把「想法」移到 .trash。");
    expect(vault.textOf(".trash/想法.md")).toBe("# 想法\r\n沒有結尾換行");
    expect(vault.textOf("想法.md")).toBeUndefined();
    expect(vault.textOf("讀書.md")).toBe("見 [[想法]] 和 [想法](想法.md)\n");
    expect(rowNames()).toEqual(["日記", "附件", "讀書.md"]);
    // Focus stays in the tree, on the next row or, with none, the one before.
    await expect.poll(focusedRow).toBe("讀書.md");
    await deleteEntry("讀書.md");
    await expect.poll(focusedRow).toBe("附件");
  });

  test("a file that is not a note goes too, its folder kept", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await userEvent.click(row("附件"));
    await deleteEntry("咖啡豆.png");
    await expect.poll(noticeText).toBe("已把「咖啡豆.png」移到 .trash。");
    const kept = await vault.readBytes(notePath(".trash/附件/咖啡豆.png"));
    expect(kept._tag === "Ok" && kept.value).toEqual(PICTURE);
    await expect.element(row("附件")).toBeVisible();
  });

  test("with the same path in .trash/ already, the name gets 2, then 3", async () => {
    const vault = notes();
    vault.writeOutside(".trash/想法.md", "更早刪的");
    await renderApp("/", ready(vault));
    await askToDelete("想法.md");
    // Made outside Kushi while the dialog was open.
    vault.writeOutside(".trash/想法 2.md", "剛刪的");
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(() => vault.textOf(".trash/想法 3.md")).toBe("# 想法\r\n沒有結尾換行");
    expect(vault.textOf(".trash/想法.md")).toBe("更早刪的");
    expect(vault.textOf(".trash/想法 2.md")).toBe("剛刪的");
  });

  test("the note list no longer lists it", async () => {
    await renderApp("/", ready(notes()));
    await deleteEntry("想法.md");
    await expect.poll(noticeText).toContain("已把「想法」");
    await userEvent.click(page.getByRole("button", { name: "最近修改" }));
    const noteList = page.getByRole("navigation", { name: "筆記清單" });
    await expect.element(noteList.getByText("讀書")).toBeVisible();
    expect(noteList.getByText("想法").query()).toBeNull();
  });
});

describe("deleting the open note", () => {
  /** Opens 想法.md and types at its start, with nothing written yet. */
  const typeInOpenNote = async (vault: MemoryVault) => {
    const app = await renderApp("/n/想法.md", ready(vault), { clock: createManualClock() });
    await expect.poll(editorText).toContain("# 想法");
    const text = document.querySelector(".kushi-editor-text") ?? panic("no editor on screen");
    await userEvent.click(text);
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(editorText).toContain("# 新想法");
    return app;
  };

  test("saves it first, and leaves the main area empty, the note not in the recent notes", async () => {
    const vault = notes();
    const { router } = await typeInOpenNote(vault);
    await deleteEntry("想法.md");
    await expect.poll(() => vault.textOf(".trash/想法.md")).toBe("# 新想法\r\n沒有結尾換行");
    await expect.poll(() => addressOf(router)).toBe("/");
    await expect.element(page.getByText("從左邊選一篇筆記。")).toBeVisible();
    await expect.poll(noticeText).toBe("已把「想法」移到 .trash。");
    expect(asksToConfirmLeaving()).toBe(false);
    expect(vault.textOf("想法.md")).toBeUndefined();
    await userEvent.click(row("讀書.md"));
    await expect.poll(() => addressOf(router)).toBe("/n/讀書.md");
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(page.getByRole("dialog", { name: "快速切換" })).toBeVisible();
    expect(paletteRows()).not.toContain("想法");
  });

  test("with changes that cannot be saved, deletes nothing and keeps them", async () => {
    const vault = notes();
    const { router } = await typeInOpenNote(vault);
    // As when permission to write notes is taken back.
    vault.failWrites(true);
    await deleteEntry("想法.md");
    await expect.poll(noticeText).toContain("「想法」還有沒存進去的修改，沒有刪除。");
    expect(addressOf(router)).toBe("/n/想法.md");
    expect(editorText()).toContain("# 新想法");
    vault.failWrites(false);
    await userEvent.click(page.getByRole("button", { name: "再試一次" }));
    await expect.poll(() => vault.textOf("想法.md")).toBe("# 新想法\r\n沒有結尾換行");
  });

  /** `vault`, its next file moved only once `release` is called, `moving` telling it is asked for. */
  const holdingMoves = (vault: MemoryVault) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    let asked = false;
    const held: MemoryVault = {
      ...vault,
      moveFile: async (...args) => {
        asked = true;
        await promise;
        return vault.moveFile(...args);
      },
    };
    return { held, moving: () => asked, release: resolve };
  };

  test("text typed while it moves is not lost: it stays open, and can be put back", async () => {
    const vault = notes();
    const { held, moving, release } = holdingMoves(vault);
    const { router } = await typeInOpenNote(held);
    await deleteEntry("想法.md");
    await expect.poll(moving).toBe(true);
    await userEvent.click(document.querySelector(".kushi-editor-text") ?? panic("no editor"));
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}更");
    await expect.poll(editorText).toContain("更");
    const typed = editorText();
    release();

    await expect.poll(() => vault.textOf(".trash/想法.md")).toBe("# 新想法\r\n沒有結尾換行");
    await expect.poll(noticeText).toContain("「想法」已經不在原來的位置");
    expect(addressOf(router)).toBe("/n/想法.md");
    expect(editorText()).toBe(typed);
    await userEvent.click(page.getByRole("button", { name: "存回原處" }));
    await expect.poll(() => vault.textOf("想法.md")).toContain("更");
  });

  test("closed with changes over the size limit, it is not deleted, and it says so", async () => {
    const vault = notes();
    const limited: MemoryVault = {
      ...vault,
      writeNote: async (path) => err(new NoteTooLarge(path, 30)),
    };
    const { router } = await typeInOpenNote(limited);
    await userEvent.click(row("讀書.md"));
    await expect.poll(() => addressOf(router)).toBe("/n/讀書.md");
    await deleteEntry("想法.md");
    await expect.poll(noticeText).toContain("「想法」還有沒存進去的修改，沒有刪除。");
    expect(vault.textOf("想法.md")).toBe("# 想法\r\n沒有結尾換行");
    await userEvent.click(row("想法.md"));
    await expect.poll(editorText).toContain("# 新想法");
  });

  test("deleting another file leaves it open", async () => {
    const vault = notes();
    const { router } = await typeInOpenNote(vault);
    await deleteEntry("讀書.md");
    await expect.poll(noticeText).toContain("已把「讀書」移到 .trash。");
    expect(addressOf(router)).toBe("/n/想法.md");
    expect(editorText()).toContain("# 新想法");
  });
});

describe("a delete that fails", () => {
  test.each([
    ["deleted", (vault: MemoryVault) => vault.deleteOutside("想法.md")],
    [
      "renamed",
      (vault: MemoryVault) => {
        vault.deleteOutside("想法.md");
        vault.writeOutside("點子.md", "# 想法\r\n沒有結尾換行");
      },
    ],
  ])("%s outside while the dialog is open: nothing is deleted, and it says so", async (_, act) => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await askToDelete("想法.md");
    act(vault);
    const renamed = vault.textOf("點子.md");
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(noticeText).toContain("「想法」已經不在原來的位置，沒有刪除。");
    expect(vault.textOf(".trash/想法.md")).toBeUndefined();
    expect(vault.textOf("點子.md")).toBe(renamed);
    // The vault was listed again.
    expect(rowNames()).not.toContain("想法.md");
    expect(rowNames().includes("點子.md")).toBe(renamed !== undefined);
  });

  test("changed outside while the dialog is open, it goes as it is now", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    await askToDelete("想法.md");
    vault.changeBeforeNextWrite("想法.md", "外面改的");
    await userEvent.click(dialogButton("刪除"));
    await expect.poll(() => vault.textOf(".trash/想法.md")).toBe("外面改的");
  });

  test("refused by the vault, it says so, the file and focus where they were", async () => {
    const vault = notes();
    await renderApp("/", ready(vault));
    vault.failWrites(true);
    await deleteEntry("想法.md");
    await expect.poll(noticeText).toContain("「想法」沒有刪除。");
    expect(vault.textOf("想法.md")).toBe("# 想法\r\n沒有結尾換行");
    expect(focusedRow()).toBe("想法.md");
  });
});
