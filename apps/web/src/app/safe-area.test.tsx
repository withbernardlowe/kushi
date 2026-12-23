// What is at the window's edges keeps clear of a phone's notch and home bar
// (安全區, MobileShell in docs/design-system.md).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import {
  canBeTapped,
  openVaultOf,
  renderApp,
  showKeyboard,
  showOnComputer,
  showOnPhone,
  showSafeAreas,
  unmountApps,
} from "./testing.tsx";

afterEach(unmountApps);

const boxOf = (target: { element: () => Element }) => target.element().getBoundingClientRect();
const button = (name: string) => page.getByRole("button", { name, exact: true });
const FILES = Array.from({ length: 30 }, (_, index) => `筆記${index}.md`);

describe("on a phone with a notch and a home bar", () => {
  const TOP = 47;
  /** Where the home bar starts, in a window 844 high. */
  const HOME_BAR = 844 - 34;

  beforeEach(async () => {
    await showOnPhone();
    showSafeAreas({ top: TOP, bottom: 34 });
  });

  test("the list page's top bar, last row and ＋ do", async () => {
    await openVaultOf(FILES);
    await expect.element(button("筆記庫")).toBeVisible();
    expect(boxOf(button("筆記庫")).top).toBeGreaterThanOrEqual(TOP);
    expect(boxOf(button("搜尋")).top).toBeGreaterThanOrEqual(TOP);
    expect(boxOf(button("新增筆記")).bottom).toBe(HOME_BAR - 24);
    // The bar's paper goes up under the notch, and the list to the bottom.
    expect(boxOf(page.getByRole("banner")).top).toBe(0);
    expect(boxOf(page.getByRole("main")).bottom).toBe(844);
    const scroller = document.querySelector(".list-page > .sidebar-body") ?? panic("no list");
    scroller.scrollTop = scroller.scrollHeight;
    const last = page.getByRole("link", { name: /^筆記29 / });
    await expect.poll(() => boxOf(last).bottom).toBeLessThan(boxOf(button("新增筆記")).top);
  });

  test("the folder page does, and only its rows scroll, the keyboard up or not", async () => {
    await openVaultOf(FILES, "/f");
    const rows = page.getByRole("navigation", { name: "目錄的內容" });
    await expect.element(rows).toBeVisible();
    const root = document.documentElement;
    expect(root.scrollHeight).toBe(844);
    expect(boxOf(button("新增筆記")).bottom).toBe(HOME_BAR - 24);
    const scroller = document.querySelector(".folder-page > .sidebar-body") ?? panic("no rows");
    const last = rows.getByRole("link").last();
    scroller.scrollTop = scroller.scrollHeight;
    expect(boxOf(last).bottom).toBeLessThan(boxOf(button("新增筆記")).top);

    await userEvent.click(button("這個目錄的選單"));
    await userEvent.click(page.getByRole("menuitem", { name: "新增目錄" }));
    const name = page.getByRole("textbox", { name: "新的名稱" });
    await expect.element(name).toHaveFocus();
    await showKeyboard(420);
    expect(root.scrollHeight).toBe(844);
    expect(canBeTapped(name.element())).toBe(true);
    scroller.scrollTop = scroller.scrollHeight;
    expect(boxOf(last).bottom).toBeLessThanOrEqual(420);
  });

  test("a note's top bar and the notices do", async () => {
    const clock = createManualClock();
    const vault = createMemoryVault({ name: "筆記庫", files: { "想法.md": "原本的" } });
    const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
    await renderApp("/n/想法.md", source, { clock });
    await userEvent.click(page.getByRole("main").getByText("原本的"));
    expect(boxOf(button("回到清單")).top).toBeGreaterThanOrEqual(TOP);
    expect(boxOf(page.getByRole("heading", { level: 1 })).top).toBeGreaterThan(
      boxOf(page.getByRole("banner")).bottom,
    );
    vault.failWrites(true);
    await userEvent.keyboard("字");
    clock.advance(1000);
    const notices = page.getByRole("status", { name: "通知" });
    await expect.element(notices.getByText(/沒有存進去/)).toBeVisible();
    expect(boxOf(notices).bottom).toBe(HOME_BAR - 16);
    // The home bar is under the keyboard then: no room is left for it twice.
    await showKeyboard(420);
    expect(boxOf(notices).bottom).toBe(420 - 8);
  });

  test("the update bar does, and is away while the keyboard is up", async () => {
    await openVaultOf(FILES, "/n/筆記0.md");
    // What `UpdateBar` shows; `renderApp` has no updater.
    const bar = document.createElement("div");
    bar.className = "update-bar";
    bar.textContent = "有新版本";
    document.body.append(bar);
    expect(bar.getBoundingClientRect().bottom).toBe(HOME_BAR - 16);
    await userEvent.click(page.getByRole("main").getByText("原本的"));
    await showKeyboard(420);
    await expect.element(bar).not.toBeVisible();
    await showKeyboard(844);
    await expect.element(bar).toBeVisible();
  });

  test("a bottom sheet's last item does", async () => {
    await openVaultOf(FILES, "/n/筆記0.md");
    await userEvent.click(button("這篇筆記的選單"));
    expect(boxOf(page.getByRole("dialog")).bottom).toBe(844);
    expect(boxOf(page.getByRole("menuitem").last()).bottom).toBeLessThanOrEqual(HOME_BAR);
  });

  test("the search and a dialog at the top do", async () => {
    await openVaultOf(FILES, "/n/筆記0.md");
    await userEvent.click(button("這篇筆記的選單"));
    await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
    await expect.element(page.getByRole("combobox")).toHaveFocus();
    expect(boxOf(page.getByRole("dialog")).top).toBe(TOP + 16);
    await userEvent.click(button("取消"));
    await userEvent.click(button("回到清單"));
    await userEvent.click(button("搜尋"));
    await expect.element(page.getByRole("combobox")).toHaveFocus();
    expect(boxOf(page.getByRole("dialog")).top).toBe(0);
    expect(boxOf(page.getByRole("combobox")).top).toBeGreaterThanOrEqual(TOP);
    const options = page.getByRole("listbox").element();
    options.scrollTop = options.scrollHeight;
    expect(boxOf(page.getByRole("option").last()).bottom).toBeLessThanOrEqual(HOME_BAR);
  });

  test("the vault list and the corner do", async () => {
    await renderApp("/", fakeVaultSource({}));
    const pick = button("開啟電腦上的目錄").or(button("連到 Kushi 伺服器")).first();
    await expect.element(pick).toBeVisible();
    const screen = document.querySelector(".vault-list") ?? panic("no vault list");
    expect(getComputedStyle(screen).paddingTop).toBe(`${TOP + 48}px`);
    const corner = document.querySelector(".page-corner") ?? panic("no corner");
    expect(corner.getBoundingClientRect().bottom).toBe(HOME_BAR - 8);
  });
});

test("on its side, in the computer's layout, the sidebar, top bar and text keep clear of the notch", async () => {
  await showOnComputer();
  showSafeAreas({ left: 59, right: 59, bottom: 21 });
  await openVaultOf(FILES, "/n/筆記0.md");
  await expect.element(button("側欄")).toBeVisible();
  expect(boxOf(button("側欄")).left).toBeGreaterThanOrEqual(59);
  expect(boxOf(page.getByRole("complementary")).left).toBe(59);
  expect(boxOf(button("這篇筆記的選單")).right).toBeLessThanOrEqual(1280 - 59);
  expect(boxOf(button("瀏覽目錄…")).bottom).toBeLessThanOrEqual(800 - 21);
});

test("a folder page in a phone's window with the notch at its side keeps clear of it", async () => {
  await showOnPhone(700, 360);
  showSafeAreas({ left: 47, right: 47, bottom: 21 });
  await openVaultOf(FILES, "/f");
  const row = page.getByRole("link", { name: "筆記0", exact: true });
  await expect.element(row).toBeVisible();
  expect(boxOf(row)).toMatchObject({ left: 47, right: 700 - 47 });
  expect(boxOf(button("新增筆記")).right).toBeLessThanOrEqual(700 - 47);
  expect(document.documentElement.scrollWidth).toBe(700);
  expect(document.documentElement.scrollHeight).toBe(360);
});
