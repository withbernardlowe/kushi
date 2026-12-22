// What every button that opens a Menu does alike (Menu in
// docs/design-system.md), at each place that has one. The breadcrumb's
// folders are in breadcrumb.test.tsx.
import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { mouse } from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { openVaultOf, renderApp, unmountApps, vaultMenuButton } from "./testing.tsx";

afterEach(unmountApps);

/** The app on the vault list, signed in to a server with one vault, 工作. */
const openVaultList = () => {
  const unused = () => panic("not used in these tests");
  const source: VaultSource = {
    ...fakeVaultSource({}),
    start: async () => ({
      _tag: "List",
      list: {
        canOpenFolders: true,
        folders: [],
        server: {
          _tag: "SignedIn",
          server: "https://kushi.test",
          vaults: [{ id: "work", name: "工作", offlineAccess: "opened" }],
        },
      },
    }),
    server: {
      suggestedAddress: "https://kushi.test",
      canSyncToFolder: false,
      signIn: unused,
      choose: unused,
      create: unused,
      setOfflineAccess: unused,
    },
  };
  return renderApp("/", source);
};

const menu = () => page.getByRole("menu");

describe.each([
  {
    place: "the ⋯ of the note open",
    open: () => openVaultOf(["想法.md"], "/n/想法.md"),
    button: () => page.getByRole("button", { name: "這篇筆記的選單" }),
    first: "改名",
  },
  {
    place: "the vault menu's button",
    open: () => openVaultOf(["想法.md"]),
    button: vaultMenuButton,
    first: "切換筆記庫…",
  },
  {
    place: "the ⋯ of a row in the vault list",
    open: openVaultList,
    button: () => page.getByRole("button", { name: "更多" }),
    first: "打開",
  },
])("$place", ({ open, button, first }) => {
  const firstItem = () => menu().getByRole("menuitem", { name: first, exact: true });

  test("↓ opens the menu onto its first item", async () => {
    await open();
    await expect.element(button()).toBeInTheDocument();
    button().element().focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(firstItem()).toHaveFocus();
  });

  test("a click leaves the focus on the button, and ↓ then goes into the menu", async () => {
    await open();
    await userEvent.click(button());
    await expect.element(firstItem()).toBeVisible();
    await expect.element(button()).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(firstItem()).toHaveFocus();
  });

  test("a press let go of elsewhere does not count: Enter then goes into the menu", async () => {
    await open();
    await expect.element(button()).toBeInTheDocument();
    const box = button().element().getBoundingClientRect();
    await mouse.down(box.left + box.width / 2, box.top + box.height / 2);
    await mouse.up(box.left + box.width / 2, box.bottom + 200);
    expect(menu().query()).toBeNull();
    button().element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(firstItem()).toHaveFocus();
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's keys (%s) do not open it", async (_, composing) => {
    await open();
    await expect.element(button()).toBeInTheDocument();
    const press = (key: string) =>
      button()
        .element()
        .dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...composing }),
        );
    press("ArrowDown");
    // Handled, the browser does not make a click of them.
    expect(press("Enter")).toBe(false);
    expect(press(" ")).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(menu().query()).toBeNull();
  });
});
