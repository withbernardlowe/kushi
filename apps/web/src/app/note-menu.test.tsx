import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { kushiServerVault } from "../adapters/kushi-server-vault.ts";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
  vi.restoreAllMocks();
});

const ready = (vault: Vault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const walk = () =>
  createMemoryVault({
    name: "日記本",
    files: { "日記/散步.md": "# 河堤\n", "想法.md": "# 想法\n" },
    folders: ["封存"],
  });

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
/** The top bar's ⋯, the menu of the note open. */
const noteMenuButton = () => page.getByRole("button", { name: "這篇筆記的選單" });
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
/** The open menu's groups, each its items' names, in order. */
const groupsOf = (menuItem: Element) => {
  const menu = menuItem.closest('[role="menu"]') ?? panic("no menu");
  const groups: string[][] = [[]];
  for (const child of menu.querySelectorAll('[role="menuitem"], .menu-separator')) {
    if (child.matches(".menu-separator")) groups.push([]);
    else groups.at(-1)?.push(child.textContent ?? "");
  }
  return groups;
};

/** How opaque `element` looks: its own opacity times every ancestor's. */
const shownOpacity = (element: Element) => () => {
  let opacity = 1;
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    opacity *= Number(getComputedStyle(at).opacity);
  }
  return opacity;
};
/** The note name at the top of the text column. */
const noteName = () => page.getByRole("textbox", { name: "筆記名稱" });
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
/** The command palette's rows, by name. */
const paletteRows = () =>
  Array.from(
    document.querySelectorAll("dialog[open] [role=option] .quick-switcher-name"),
    (name) => name.textContent,
  );
/** Opens the command palette on ⌘P or Ctrl+P. */
const openPalette = async () => {
  await userEvent.keyboard("{ControlOrMeta>}p{/ControlOrMeta}");
  await expect.element(page.getByRole("dialog", { name: "命令面板" })).toBeVisible();
};

/** Opens `path` in an app on `vault`, its text on screen. */
const openNote = async (vault: MemoryVault, path: string, shownText: string) => {
  const app = await renderApp(`/n/${path}`, ready(vault));
  await expect.poll(editorText).toBe(shownText);
  return app;
};

describe("the ⋯ menu of the note open", () => {
  test("lists 改名、搬移到… and then 列印…", async () => {
    await openNote(walk(), "日記/散步.md", "# 河堤\n");
    await userEvent.click(noteMenuButton());
    await expect.element(item("改名")).toBeVisible();
    expect(groupsOf(item("改名").element())).toEqual([["改名", "搬移到…"], ["列印…"]]);
  });

  test("opens from the keyboard onto 改名, and Esc closes it, back on ⋯", async () => {
    await openNote(walk(), "想法.md", "# 想法\n");
    noteMenuButton().element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("改名")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => item("改名").query()).toBeNull();
    await expect.element(noteMenuButton()).toHaveFocus();
  });

  test("fades out with the top bar while typing immersed", async () => {
    await openNote(walk(), "想法.md", "# 想法\n");
    await userEvent.click(page.getByRole("button", { name: "側欄" }));
    await userEvent.click(document.querySelector(".kushi-line") ?? panic("no line"));
    await userEvent.keyboard("字");
    await expect.poll(shownOpacity(noteMenuButton().element())).toBe(0);
  });

  test("is not there before a note is opened, nor are the note's commands", async () => {
    await renderApp("/", ready(walk()));
    await expect.element(page.getByRole("button", { name: "側欄" })).toBeVisible();
    expect(noteMenuButton().query()).toBeNull();
    expect(page.getByRole("button", { name: "更多" }).query()).toBeNull();
    await openPalette();
    expect(paletteRows()).not.toContain("改名");
    expect(paletteRows()).not.toContain("搬移到…");
  });

  test("is not there on 活動紀錄, nor are the note's commands", async () => {
    const vault = kushiServerVault("日記本", createMemoryServerVault({ files: { "想法.md": "" } }));
    await renderApp("/activity", ready(vault));
    await expect.element(page.getByRole("heading", { name: "活動紀錄", level: 1 })).toBeVisible();
    expect(noteMenuButton().query()).toBeNull();
    await openPalette();
    expect(paletteRows()).not.toContain("改名");
    expect(paletteRows()).not.toContain("搬移到…");
  });

  test("is not there on the vault list", async () => {
    await renderApp("/", fakeVaultSource({}));
    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
    expect(noteMenuButton().query()).toBeNull();
  });
});

describe("改名 from ⋯", () => {
  test("puts the note name in editing, all of it selected; typing a name and Enter renames the note", async () => {
    const vault = walk();
    const { router } = await openNote(vault, "日記/散步.md", "# 河堤\n");
    await userEvent.click(noteMenuButton());
    await userEvent.click(item("改名"));
    await expect.element(noteName()).toHaveFocus();
    expect(getSelection()?.toString()).toBe("散步");
    await userEvent.keyboard("夜跑{Enter}");
    await expect.poll(() => vault.textOf("日記/夜跑.md")).toBe("# 河堤\n");
    expect(vault.textOf("日記/散步.md")).toBeUndefined();
    await expect.poll(() => addressOf(router)).toBe("/n/日記/夜跑.md");
  });

  test("works with the sidebar closed", async () => {
    await openNote(walk(), "想法.md", "# 想法\n");
    await userEvent.click(page.getByRole("button", { name: "側欄" }));
    expect(document.querySelector<HTMLElement>(".sidebar")?.hidden).toBe(true);
    await userEvent.click(noteMenuButton());
    await userEvent.click(item("改名"));
    await expect.element(noteName()).toHaveFocus();
    expect(getSelection()?.toString()).toBe("想法");
  });
});

describe("搬移到… from ⋯", () => {
  test("opens the file tree's dialog, and the note moves to the folder chosen", async () => {
    const vault = walk();
    const { router } = await openNote(vault, "想法.md", "# 想法\n");
    await userEvent.click(noteMenuButton());
    await userEvent.click(item("搬移到…"));
    await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(() => vault.textOf("封存/想法.md")).toBe("# 想法\n");
    expect(vault.textOf("想法.md")).toBeUndefined();
    expect(page.getByRole("dialog").query()).toBeNull();
    await expect.poll(() => addressOf(router)).toBe("/n/封存/想法.md");
    await expect.element(row("想法.md")).toBeVisible();
  });

  test("a move that fails says so, the note where it was and still open, focus back on ⋯", async () => {
    const vault = walk();
    const { router } = await openNote(vault, "想法.md", "# 想法\n");
    vault.failWrites(true);
    await userEvent.click(noteMenuButton());
    await userEvent.click(item("搬移到…"));
    await userEvent.keyboard("封存{Enter}");
    await expect
      .poll(() => Array.from(document.querySelectorAll(".notice"), (n) => n.textContent).join(""))
      .toContain("「想法」沒有搬移。");
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
    expect(addressOf(router)).toBe("/n/想法.md");
    await expect.element(noteMenuButton()).toHaveFocus();
  });

  test("Esc closes the dialog, the note where it was, focus back on ⋯", async () => {
    const vault = walk();
    await openNote(vault, "想法.md", "# 想法\n");
    await userEvent.click(noteMenuButton());
    await userEvent.click(item("搬移到…"));
    await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => page.getByRole("dialog").query()).toBeNull();
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
    await expect.element(noteMenuButton()).toHaveFocus();
  });
});

describe("列印… from ⋯", () => {
  test("prints with the browser", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    await openNote(walk(), "想法.md", "# 想法\n");
    await userEvent.click(noteMenuButton());
    await userEvent.click(item("列印…"));
    expect(print).toHaveBeenCalledOnce();
  });
});

describe("the note's commands in the command palette", () => {
  test("改名 does what it does from ⋯", async () => {
    await openNote(walk(), "日記/散步.md", "# 河堤\n");
    await openPalette();
    await userEvent.keyboard("改名{Enter}");
    await expect.element(noteName()).toHaveFocus();
    expect(getSelection()?.toString()).toBe("散步");
  });

  test("搬移到… does what it does from ⋯", async () => {
    const vault = walk();
    await openNote(vault, "想法.md", "# 想法\n");
    await openPalette();
    await userEvent.keyboard("搬移{Enter}");
    await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("封存{Enter}");
    await expect.poll(() => vault.textOf("封存/想法.md")).toBe("# 想法\n");
  });
});
