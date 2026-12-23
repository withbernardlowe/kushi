import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { inChromium } from "../editor/view/testing.ts";
import {
  addressOf,
  canBeTapped,
  emulateTouchScreen,
  openVaultOf,
  showKeyboard,
  showOnPhone,
  unmountApps,
} from "./testing.tsx";

beforeEach(() => showOnPhone());
afterEach(unmountApps);

const dialog = () => page.getByRole("dialog", { name: /搬移到…$/ });
const button = (name: string) => dialog().getByRole("button", { name, exact: true }).element();
const boxOf = (element: Element) => element.getBoundingClientRect();

/** Opens 搬移到… for 想法, in a vault with more folders than fit above the keyboard. */
const openMoveDialog = async () => {
  const folders = Array.from({ length: 20 }, (_, index) => `目錄 ${index}/筆記.md`);
  const app = await openVaultOf(["想法.md", ...folders], "/n/想法.md");
  await userEvent.click(page.getByRole("button", { name: "這篇筆記的選單" }));
  await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
  await expect.element(dialog().getByRole("combobox")).toHaveFocus();
  return app;
};

/** The last folder listed, scrolled to. */
const lastFolder = () => {
  const last =
    Array.from(document.querySelectorAll("dialog[open] [role=option]")).at(-1) ??
    panic("no folder listed");
  last.scrollIntoView({ block: "nearest" });
  return last;
};

describe("a dialog that is typed in, in the phone layout", () => {
  test("is at the top of the window", async () => {
    await openMoveDialog();
    expect(boxOf(dialog().element()).top).toBeLessThanOrEqual(24);
  });

  test.runIf(inChromium)(
    "its last folder and its buttons can be tapped with the keyboard up",
    async () => {
      await emulateTouchScreen();
      await openMoveDialog();
      for (const top of [0, 60]) {
        await showKeyboard(420, top);
        expect(canBeTapped(dialog().getByRole("combobox").element())).toBe(true);
        expect(canBeTapped(lastFolder())).toBe(true);
        expect(canBeTapped(button("取消"))).toBe(true);
        expect(canBeTapped(button("搬移"))).toBe(true);
      }
    },
  );

  test("so they can where the browser makes the window itself smaller", async () => {
    await openMoveDialog();
    await showOnPhone(390, 420);
    await expect.poll(() => canBeTapped(button("搬移"))).toBe(true);
    expect(canBeTapped(lastFolder())).toBe(true);
  });
});

describe("the system's back with a dialog open", () => {
  test("closes 搬移到… opened from ⋯'s sheet and stays on the note", async () => {
    const { router } = await openMoveDialog();
    router.history.back();
    await expect.poll(() => dialog().query()).toBeNull();
    expect(addressOf(router)).toBe("/n/想法.md");
    // Only the dialog's own entry was taken: ⋯ and 搬移到… open again as before.
    await userEvent.click(page.getByRole("button", { name: "這篇筆記的選單" }));
    await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
    await expect.element(dialog().getByRole("combobox")).toHaveFocus();
    await userEvent.click(button("取消"));
    await expect.poll(() => dialog().query()).toBeNull();
    expect(addressOf(router)).toBe("/n/想法.md");
  });
});
