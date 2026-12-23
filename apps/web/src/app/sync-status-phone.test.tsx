// The sync status's details (同步狀態) in the phone layout (MobileShell in
// docs/design-system.md): a Bottom Sheet with what a computer's popover says.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { kushiServerVault } from "../adapters/kushi-server-vault.ts";
import type { RemoteStatus } from "../adapters/remote-vault.ts";
import { inChromium, mouse } from "../editor/view/testing.ts";
import {
  addressOf,
  emulateTouchScreen,
  renderApp,
  showOnComputer,
  showOnPhone,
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

const NOW = new Date(2026, 11, 10, 9, 5);

const status = (name: string) => page.getByRole("button", { name, exact: true });
/** The details, in a sheet or a popover. */
const details = () => page.getByRole("dialog", { name: "同步狀態" });
const sheetIsOpen = () => document.querySelector("dialog[open]") !== null;

/**
 * Opens a vault on a server whose last change is a conflict copy, then the
 * details of the sync status, which reads `label`; `remote` is what is not
 * as in a vault that is synced.
 */
const openDetails = async (label: string, remote: Partial<RemoteStatus> = {}) => {
  const server = createMemoryServerVault(
    { files: { "搬家.md": "# 搬家\n", "想法.md": "" } },
    { now: () => NOW.getTime() },
  );
  const copied = await server.create(
    notePath("搬家（Kushi 衝突 12-10 09.05）.md"),
    encodeUtf8("另一台寫的"),
    { conflictOf: notePath("搬家.md") },
  );
  if (copied._tag === "Err") panic("no conflict copy", copied.error);
  const synced = kushiServerVault("日記本", server);
  const vault = { ...synced, remote: { ...synced.remote, ...remote } };
  const { router } = await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
    clock: createManualClock(NOW),
  });
  await userEvent.click(status(label));
  await expect.element(details()).toBeVisible();
  expect(sheetIsOpen()).toBe(true);
  return { router };
};

describe("the sync status's details in the phone layout", () => {
  test("open as a sheet at the bottom of the window, a conflict the last thing that happened", async () => {
    await openDetails("已同步");
    const { left, right, bottom } = details().element().getBoundingClientRect();
    expect({ left, right, bottom }).toEqual({ left: 0, right: 390, bottom: 844 });
    await expect.element(details().getByText("「日記本」已同步")).toBeVisible();
    await expect.element(details().getByText("最近：09:05 另存 1 份衝突副本")).toBeVisible();
  });

  test("offline, say so and that renaming waits", async () => {
    await openDetails("離線", { online: () => false });
    await expect.element(details().getByText("離線中")).toBeVisible();
    await expect.element(details().getByText("恢復連線後自動同步。離線時無法改名。")).toBeVisible();
  });

  test("offline with changes to send, say how many", async () => {
    await openDetails("離線 · 3 筆待送", { online: () => false, pending: () => 3 });
    await expect
      .element(details().getByText("3 筆修改還沒送出，恢復連線後自動送出。離線時無法改名。"))
      .toBeVisible();
  });

  test("a file that did not sync opens, the sheet closing", async () => {
    const { router } = await openDetails("已同步 · 1 個檔案沒同步", {
      localFolder: "日記本",
      unsynced: () => [
        { path: "想法.md", reason: { _tag: "TooLarge", size: 1_600_000, limit: 1_500_000 } },
      ],
    });
    await expect.element(details().getByText("1.6 MB，超過 1.5 MB 的上限")).toBeVisible();
    await userEvent.click(details().getByRole("button", { name: "想法.md" }));
    await expect.poll(() => addressOf(router)).toBe("/n/想法.md");
    expect(sheetIsOpen()).toBe(false);
  });

  test("活動紀錄 opens the activity log, and back leads from there to the page before", async () => {
    const { router } = await openDetails("已同步");
    await userEvent.click(details().getByRole("link", { name: "活動紀錄" }));
    await expect.poll(() => addressOf(router)).toBe("/activity");
    await expect.element(page.getByRole("heading", { name: "活動紀錄", level: 1 })).toBeVisible();
    expect(sheetIsOpen()).toBe(false);
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/");
  });

  test("close on a click outside and on the system's back, the page as it was", async () => {
    const { router } = await openDetails("已同步");
    await mouse.click(195, 100);
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(status("已同步")).toHaveFocus();

    await userEvent.click(status("已同步"));
    await expect.poll(sheetIsOpen).toBe(true);
    router.history.back();
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(status("已同步")).toHaveFocus();
    expect(addressOf(router)).toBe("/");
  });

  test("are the popover again on a computer's window, and closed on the way", async () => {
    await openDetails("已同步");
    await showOnComputer();
    await expect.poll(sheetIsOpen).toBe(false);
    await userEvent.click(status("已同步"));
    await expect.element(details().getByText("「日記本」已同步")).toBeVisible();
    expect(sheetIsOpen()).toBe(false);
    expect(details().element().matches(":popover-open")).toBe(true);

    await showOnPhone();
    await expect.element(details()).not.toBeInTheDocument();
    await showOnComputer();
    await expect.element(status("已同步")).toHaveAttribute("aria-expanded", "false");
  });

  test.runIf(inChromium)("what can be tapped in them is at least 44px high", async () => {
    await emulateTouchScreen();
    await openDetails("1 個檔案同步失敗", {
      localFolder: "日記本",
      unsynced: () => [{ path: "想法.md", reason: { _tag: "ServerFailed", status: 500 } }],
      retryNow: () => undefined,
    });
    const targets = document.querySelectorAll("dialog[open] :is(a, button)");
    expect(targets).toHaveLength(3);
    for (const target of targets) {
      expect(target.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
  });
});
