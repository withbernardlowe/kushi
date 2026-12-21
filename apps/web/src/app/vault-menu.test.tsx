// The vault menu (筆記庫選單) at the top of the sidebar, for a folder on
// this computer and for a vault on a Kushi server, and its commands in the
// command palette.
import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { kushiServerVault } from "../adapters/kushi-server-vault.ts";
import { addressOf, renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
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

/** The command palette's rows, by name. */
const paletteRows = () =>
  Array.from(
    document.querySelectorAll("dialog[open] [role=option] .quick-switcher-name"),
    (name) => name.textContent,
  );
const openPalette = async () => {
  await userEvent.keyboard("{ControlOrMeta>}p{/ControlOrMeta}");
  await expect.element(page.getByRole("dialog", { name: "命令面板" })).toBeVisible();
};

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

  test("has only 切換筆記庫…, which shows the vault list", async () => {
    const { router } = await renderApp("/n/a.md", onThisComputer());
    await userEvent.click(vaultName());
    await expect.element(item("切換筆記庫…")).toBeVisible();
    expect(vaultName().element().getAttribute("aria-expanded")).toBe("true");
    expect(itemsOf(item("切換筆記庫…").element())).toEqual(["切換筆記庫…"]);

    await userEvent.click(item("切換筆記庫…"));
    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
    expect(addressOf(router)).toBe("/");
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

  test("the command palette has 切換筆記庫… but not 離線存取… or 活動紀錄", async () => {
    await renderApp("/", onThisComputer());
    await expect.element(vaultName()).toBeVisible();
    await openPalette();
    expect(paletteRows()).toContain("切換筆記庫…");
    expect(paletteRows()).not.toContain("離線存取…");
    expect(paletteRows()).not.toContain("活動紀錄");
  });
});

describe("the vault menu, for a vault on a server", () => {
  test("has 離線存取…, 活動紀錄 and 切換筆記庫…, in that order", async () => {
    await renderApp("/", onServer());
    await userEvent.click(vaultName());
    await expect.element(item("切換筆記庫…")).toBeVisible();
    expect(itemsOf(item("切換筆記庫…").element())).toEqual([
      "離線存取…",
      "活動紀錄",
      "切換筆記庫…",
    ]);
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

    await openPalette();
    expect(paletteRows()).toEqual(expect.arrayContaining(["離線存取…", "活動紀錄", "切換筆記庫…"]));
    await userEvent.keyboard("離線存取{Enter}");
    const dialog = page.getByRole("dialog", { name: "在這台裝置上，「日記本」要存多少？" });
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => dialog.query()).toBeNull();

    await openPalette();
    await userEvent.keyboard("活動紀錄{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/activity");

    await openPalette();
    await userEvent.keyboard("切換筆記庫{Enter}");
    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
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
