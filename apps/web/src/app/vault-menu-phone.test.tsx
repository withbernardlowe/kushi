// The vault menu (筆記庫選單) in the phone layout (MobileShell in
// docs/design-system.md): a Bottom Sheet with the computer's items.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { kushiServerVault } from "../adapters/kushi-server-vault.ts";
import { mouse } from "../editor/view/testing.ts";
import { runningBuild } from "./update/running-build.ts";
import {
  addressOf,
  renderApp,
  showOnComputer,
  showOnPhone,
  textsOf,
  unmountApps,
} from "./testing.tsx";

beforeEach(async () => {
  localStorage.clear();
  await showOnPhone();
});
afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const vaultName = () => page.getByRole("button", { name: "日記本", exact: true });
const sheet = () => page.getByRole("dialog", { name: "筆記庫選單" });
const sheetIsOpen = () => sheet().query() !== null;
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });

/** Opens a vault on a server at the first page, and its menu. */
const openMenu = async () => {
  const vault = kushiServerVault(
    "日記本",
    createMemoryServerVault({ files: { "a.md": "# 甲\n" } }),
  );
  const app = await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault } }));
  await userEvent.click(vaultName());
  await expect.element(sheet()).toBeVisible();
  return app;
};

describe("the vault menu in the phone layout", () => {
  test("opens a sheet at the bottom of the window with the computer's items, then its corner's", async () => {
    await openMenu();
    expect(textsOf("dialog[open] [role=menuitem]")).toEqual([
      "離線存取…",
      "活動紀錄",
      "切換筆記庫…",
      "標記問題…",
      "深色 關",
      `版本 ${runningBuild.commit}`,
    ]);
    const { left, right, bottom } = sheet().element().getBoundingClientRect();
    expect({ left, right, bottom }).toEqual({ left: 0, right: 390, bottom: 844 });
  });

  test("離線存取… opens its dialog", async () => {
    await openMenu();
    await userEvent.click(item("離線存取…"));
    await expect
      .element(page.getByRole("dialog", { name: "在這台裝置上，「日記本」要存多少？" }))
      .toBeVisible();
    expect(sheetIsOpen()).toBe(false);
  });

  test("back closes 離線存取…'s dialog, opened from the sheet, and the next one leaves the page", async () => {
    const { router } = await openMenu();
    await userEvent.click(item("活動紀錄"));
    await expect.poll(() => addressOf(router)).toBe("/activity");
    router.history.push("/");
    await userEvent.click(vaultName());
    await userEvent.click(item("離線存取…"));
    const dialog = page.getByRole("dialog", { name: "在這台裝置上，「日記本」要存多少？" });
    await expect.element(dialog).toBeVisible();
    router.history.back();
    await expect.poll(() => dialog.query()).toBeNull();
    expect(addressOf(router)).toBe("/");
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/activity");
  });

  test("活動紀錄 opens the activity log, and back leads from there to the page before", async () => {
    const { router } = await openMenu();
    await userEvent.click(item("活動紀錄"));
    await expect.poll(() => addressOf(router)).toBe("/activity");
    expect(sheetIsOpen()).toBe(false);
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/");
  });

  test("切換筆記庫… shows the vault list", async () => {
    await openMenu();
    await userEvent.click(item("切換筆記庫…"));
    await expect.element(page.getByRole("button", { name: "開啟電腦上的目錄" })).toBeVisible();
    expect(sheetIsOpen()).toBe(false);
  });

  test("closes on a click outside and on the system's back, the page as it was", async () => {
    const { router } = await openMenu();
    await mouse.click(195, 100);
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(vaultName()).toHaveFocus();

    await userEvent.click(vaultName());
    await expect.element(sheet()).toBeVisible();
    router.history.back();
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(vaultName()).toHaveFocus();
    expect(addressOf(router)).toBe("/");
  });

  test("is the menu under the vault's name again on a computer's window", async () => {
    await openMenu();
    await showOnComputer();
    await expect.poll(sheetIsOpen).toBe(false);
    await userEvent.click(vaultName());
    await expect.element(item("切換筆記庫…")).toBeVisible();
    expect(sheetIsOpen()).toBe(false);
    expect(document.querySelector(".vault-menu:popover-open")).not.toBeNull();
  });
});
