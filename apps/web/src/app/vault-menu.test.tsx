// The vault menu (筆記庫選單) at the top of the sidebar, for a folder on
// this computer and for a vault on a Kushi server, and its commands in the
// command palette.
import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { kushiServerVault } from "../adapters/kushi-server-vault.ts";
import {
  addressOf,
  openCommandPalette,
  paletteRows,
  renderApp,
  showOnPhone,
  unmountApps,
} from "./testing.tsx";
import { runningBuild } from "./update/running-build.ts";

afterEach(() => {
  unmountApps();
  delete document.documentElement.dataset["theme"];
  localStorage.clear();
});

const files = { "a.md": "# 甲\n" };
const onThisComputer = () =>
  fakeVaultSource({
    start: { _tag: "Ready", vault: createMemoryVault({ name: "日記本", files }) },
  });
const onServer = () =>
  fakeVaultSource({
    start: { _tag: "Ready", vault: kushiServerVault("日記本", createMemoryServerVault({ files })) },
  });

const vaultName = () => page.getByRole("button", { name: "日記本", exact: true });
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
/** The open menu's items, by their text. */
const itemsOf = (menuItem: Element) =>
  [
    ...(menuItem.closest('[role="menu"]') ?? panic("no menu")).querySelectorAll(
      '[role="menuitem"]',
    ),
  ].map((each) => each.textContent?.replace(/\s+/g, " ").trim() ?? "");

describe("the vault menu, for a folder on this computer", () => {
  test("is the vault's name at the top of the sidebar, a button for a menu", async () => {
    await renderApp("/", onThisComputer());
    await expect.element(vaultName()).toBeVisible();
    const button = vaultName().element();
    expect(button.closest(".sidebar")).not.toBeNull();
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  test("cuts a long name short with …, the sidebar as wide as for a short one", async () => {
    await renderApp("/", onThisComputer());
    await expect.element(vaultName()).toBeVisible();
    const sidebar = () => document.querySelector(".sidebar") ?? panic("no sidebar");
    const width = sidebar().getBoundingClientRect().width;
    unmountApps();

    const long = "一個名字很長很長很長很長很長很長很長很長很長很長很長的筆記庫";
    await renderApp(
      "/",
      fakeVaultSource({
        start: { _tag: "Ready", vault: createMemoryVault({ name: long, files }) },
      }),
    );
    await expect.element(page.getByRole("button", { name: long })).toBeVisible();
    expect(sidebar().getBoundingClientRect().width).toBe(width);
    const name = document.querySelector(".vault-menu-name") ?? panic("no vault name");
    expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
    expect(getComputedStyle(name).textOverflow).toBe("ellipsis");
  });

  test("has 切換筆記庫…, which shows the vault list, 標記問題…, 深色 and 版本", async () => {
    const { router } = await renderApp("/n/a.md", onThisComputer());
    await userEvent.click(vaultName());
    await expect.element(item("切換筆記庫…")).toBeVisible();
    expect(vaultName().element().getAttribute("aria-expanded")).toBe("true");
    expect(itemsOf(item("切換筆記庫…").element())).toEqual([
      "切換筆記庫…",
      "標記問題…",
      "深色 關",
      `版本 ${runningBuild.commit}`,
    ]);

    await userEvent.click(item("切換筆記庫…"));
    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
    expect(addressOf(router)).toBe("/");
  });

  test("opens under the name, from its left edge and at least as wide", async () => {
    await renderApp("/", onThisComputer());
    await userEvent.click(vaultName());
    await expect.element(item("切換筆記庫…")).toBeVisible();
    const name = vaultName().element().getBoundingClientRect();
    const menu = (
      document.querySelector(".vault-menu") ?? panic("no vault menu")
    ).getBoundingClientRect();
    expect(Math.abs(menu.left - name.left)).toBeLessThan(1);
    expect(menu.top).toBeGreaterThanOrEqual(name.bottom);
    expect(menu.width).toBeGreaterThan(name.width - 1);
  });

  test("opens from the keyboard onto its first item, and Esc closes it, back on the name", async () => {
    await renderApp("/", onThisComputer());
    await expect.element(vaultName()).toBeVisible();
    vaultName().element().focus();
    await userEvent.keyboard(" ");
    await expect.element(item("切換筆記庫…")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => item("切換筆記庫…").query()).toBeNull();
    await expect.element(vaultName()).toHaveFocus();
  });

  test("the command palette has 切換筆記庫… and 標記問題… but not 離線存取… or 活動紀錄", async () => {
    await renderApp("/", onThisComputer());
    await expect.element(vaultName()).toBeVisible();
    await openCommandPalette();
    expect(paletteRows()).toContain("切換筆記庫…");
    expect(paletteRows()).not.toContain("離線存取…");
    expect(paletteRows()).not.toContain("活動紀錄");
    expect(paletteRows()).toContain("標記問題…");
  });
});

describe("the vault menu, for a vault on a server", () => {
  test("has 離線存取…, 活動紀錄 and 切換筆記庫…, then 標記問題… apart, then 深色 and 版本", async () => {
    await renderApp("/", onServer());
    await userEvent.click(vaultName());
    await expect.element(item("切換筆記庫…")).toBeVisible();
    expect(itemsOf(item("切換筆記庫…").element())).toEqual([
      "離線存取…",
      "活動紀錄",
      "切換筆記庫…",
      "標記問題…",
      "深色 關",
      `版本 ${runningBuild.commit}`,
    ]);
    expect(item("標記問題…").element().previousElementSibling?.tagName).toBe("HR");
    expect(item("深色 關").element().previousElementSibling?.tagName).toBe("HR");
  });

  test("離線存取… opens the offline access dialog", async () => {
    await renderApp("/", onServer());
    await userEvent.click(vaultName());
    await userEvent.click(item("離線存取…"));
    await expect
      .element(page.getByRole("dialog", { name: "在這台裝置上，「日記本」要存多少？" }))
      .toBeVisible();
  });

  test("活動紀錄 opens the activity log in the main area, reached from the keyboard", async () => {
    const { router } = await renderApp("/", onServer());
    await expect.element(vaultName()).toBeVisible();
    vaultName().element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("離線存取…")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(item("活動紀錄")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/activity");
    await expect.element(page.getByRole("heading", { name: "活動紀錄", level: 1 })).toBeVisible();
  });

  test("the command palette runs each of the three, the sidebar closed", async () => {
    const { router } = await renderApp("/", onServer());
    await expect.element(vaultName()).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "側欄" }));

    await openCommandPalette();
    expect(paletteRows()).toEqual(
      expect.arrayContaining(["離線存取…", "活動紀錄", "切換筆記庫…", "標記問題…"]),
    );
    await userEvent.keyboard("離線存取{Enter}");
    const dialog = page.getByRole("dialog", { name: "在這台裝置上，「日記本」要存多少？" });
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => dialog.query()).toBeNull();

    await openCommandPalette();
    await userEvent.keyboard("活動紀錄{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/activity");

    await openCommandPalette();
    await userEvent.keyboard("切換筆記庫{Enter}");
    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
  });
});

describe("深色 and 版本", () => {
  const isDark = () => getComputedStyle(document.body).backgroundColor === "rgb(38, 38, 38)";
  const editor = () =>
    document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
  const version = () => page.getByRole("dialog", { name: "版本" });

  /** Opens the note with its first two characters, `# `, selected. */
  const withSelection = async () => {
    const app = await renderApp("/n/a.md", onThisComputer());
    await expect.poll(() => document.querySelector(".kushi-line")?.textContent).toContain("甲");
    editor().focus();
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{ArrowLeft}");
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{/Shift}");
    await expect.poll(() => getSelection()?.toString()).toBe("# ");
    return app;
  };
  /** What is typed now takes the place of what `withSelection` selected. */
  const expectSelectionKept = async () => {
    expect(getSelection()?.toString()).toBe("# ");
    editor().focus();
    await userEvent.keyboard("乙");
    await expect.poll(() => document.querySelector(".kushi-line")?.textContent).toBe("乙甲");
  };

  test("深色 in the menu switches, says so, and leaves the editor's selection", async () => {
    await withSelection();
    await userEvent.click(vaultName());
    await userEvent.click(item("深色 關"));
    expect(isDark()).toBe(true);
    await expect.element(vaultName()).toHaveFocus();
    await userEvent.click(vaultName());
    await expect.element(item("深色 開")).toBeVisible();
    await userEvent.click(item("深色 開"));
    expect(isDark()).toBe(false);
    // The system's theme again: followed, not pinned.
    expect(localStorage.getItem("kushi-theme")).toBeNull();
    await expectSelectionKept();
  });

  test("深色 in the command palette switches, the sidebar closed, back in the editor", async () => {
    await withSelection();
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}\\{/Shift}{/ControlOrMeta}");
    await openCommandPalette();
    await userEvent.keyboard("深色{Enter}");
    await expect.poll(isDark).toBe(true);
    expect(document.activeElement).toBe(editor());
    await expectSelectionKept();
  });

  test("版本 in the menu opens the version's details in a dialog, Esc back on the vault's name", async () => {
    await renderApp("/", onThisComputer());
    await userEvent.click(vaultName());
    await userEvent.click(item(`版本 ${runningBuild.commit}`));
    await expect.element(version()).toBeVisible();
    await expect.element(version().getByText(`目前版本 ${runningBuild.commit}`)).toBeVisible();
    await expect.element(version().getByRole("button", { name: "檢查更新" })).toBeVisible();
    await expect.element(version().getByRole("button", { name: "強制重設" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(version()).not.toBeInTheDocument();
    await expect.element(vaultName()).toHaveFocus();
  });

  test("版本 in the command palette opens it with the sidebar closed, 關閉 back in the editor", async () => {
    await withSelection();
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}\\{/Shift}{/ControlOrMeta}");
    await openCommandPalette();
    await userEvent.keyboard("版本{Enter}");
    await expect.element(version()).toBeVisible();
    await userEvent.click(version().getByRole("button", { name: "關閉" }));
    await expect.element(version()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(editor());
    await expectSelectionKept();
  });

  test("版本 in the phone layout's command palette opens its sheet, Esc back where it was", async () => {
    await showOnPhone();
    await withSelection();
    await openCommandPalette();
    await userEvent.keyboard("版本{Enter}");
    await expect.element(version()).toBeVisible();
    const { bottom } = version().element().getBoundingClientRect();
    expect(bottom).toBe(innerHeight);
    await userEvent.keyboard("{Escape}");
    await expect.element(version()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(editor());
  });

  const inCorner = () =>
    page
      .getByRole("button", { name: "深色", exact: true })
      .or(page.getByRole("button", { name: runningBuild.commit, exact: true }));

  test("the window's corner has neither until it is known whether a vault opens", async () => {
    const source = onThisComputer();
    const answers = Promise.withResolvers<void>();
    await renderApp("/", {
      ...source,
      start: async () => {
        await answers.promise;
        return source.start();
      },
    });
    expect(inCorner().elements()).toHaveLength(0);
    answers.resolve();
    await expect.element(vaultName()).toBeVisible();
    expect(inCorner().elements()).toHaveLength(0);
  });

  test("the window's corner has them when starting takes long, so an app stuck there can be reset", async () => {
    const clock = createManualClock(new Date(2026, 11, 10, 22, 0));
    const stuck = { ...onThisComputer(), start: () => new Promise<never>(() => {}) };
    await renderApp("/", stuck, { clock });
    expect(inCorner().elements()).toHaveLength(0);
    clock.advance(5000);
    await expect.poll(() => inCorner().elements()).toHaveLength(2);
    await userEvent.click(page.getByRole("button", { name: runningBuild.commit, exact: true }));
    await expect.element(page.getByRole("button", { name: "強制重設" })).toBeVisible();
  });

  test("the window's corner has them only until a vault is open", async () => {
    await renderApp("/", onThisComputer());
    await expect.element(vaultName()).toBeVisible();
    expect(inCorner().elements()).toHaveLength(0);
    await userEvent.click(vaultName());
    await userEvent.click(item("切換筆記庫…"));
    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
    expect(inCorner().elements()).toHaveLength(2);
  });
});

describe("the ⋯ menu", () => {
  test("no longer has the vault's items, nor 快速切換…", async () => {
    await renderApp("/n/a.md", onServer());
    await userEvent.click(page.getByRole("button", { name: "這篇筆記的選單" }));
    await expect.element(item("改名")).toBeVisible();
    expect(itemsOf(item("改名").element())).toEqual(["改名", "搬移到…", "列印…"]);
  });
});
