import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { inChromium, mouse } from "../editor/view/testing.ts";
import {
  addressOf,
  emulateTouchScreen,
  openVaultOf,
  showOnComputer,
  showOnPhone,
  textsOf,
  touchDrag,
  unmountApps,
} from "./testing.tsx";

beforeEach(() => showOnPhone());
afterEach(unmountApps);

const noteMenuButton = () => page.getByRole("button", { name: "這篇筆記的選單" });
/** The Bottom Sheet (底部面板) ⋯ opens. */
const sheet = () => page.getByRole("dialog", { name: "這篇筆記的選單" });
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
const boxOf = (target: { element: () => Element }) => target.element().getBoundingClientRect();

/** Opens a vault at 專案/搬家.md, and its ⋯. */
const openMenu = async () => {
  const app = await openVaultOf(["專案/搬家.md", "想法.md"], "/n/專案/搬家.md");
  await userEvent.click(noteMenuButton());
  await expect.element(sheet()).toBeVisible();
  return app;
};

const sheetIsOpen = () => sheet().query() !== null;

describe("the ⋯ menu in the phone layout", () => {
  test("opens a sheet at the bottom of the window, under the note's name, with the computer's items", async () => {
    await openMenu();
    expect(textsOf("dialog[open] [role=menuitem]")).toEqual(["改名", "搬移到…", "列印…"]);
    await expect.element(sheet().getByText("搬家", { exact: true })).toBeVisible();
    const { left, right, bottom, top } = boxOf(sheet());
    expect({ left, right, bottom }).toEqual({ left: 0, right: 390, bottom: 844 });
    expect(top).toBeGreaterThan(400);
  });

  test("an item does what it does on a computer: 改名 edits the note's name", async () => {
    const { router, vault } = await openMenu();
    await userEvent.click(item("改名"));
    await expect.element(page.getByRole("textbox", { name: "筆記名稱" })).toHaveFocus();
    expect(sheet().query()).toBeNull();
    await userEvent.keyboard("新家{Enter}");
    await expect.poll(() => vault.textOf("專案/新家.md")).toBe("原本的\n");
    await expect.poll(() => addressOf(router)).toBe("/n/專案/新家.md");
  });

  test("搬移到… opens its dialog, and Esc there leads back to ⋯", async () => {
    await openMenu();
    await userEvent.click(item("搬移到…"));
    await expect.element(page.getByRole("combobox")).toHaveFocus();
    expect(sheet().query()).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.element(noteMenuButton()).toHaveFocus();
  });

  test("closes on a click outside, not on one on the sheet itself", async () => {
    await openMenu();
    const { top } = boxOf(sheet());
    await mouse.click(195, top + 4);
    await expect.element(sheet()).toBeVisible();
    await mouse.click(195, 100);
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(noteMenuButton()).toHaveFocus();
  });

  test("closes on Esc", async () => {
    await openMenu();
    await userEvent.keyboard("{Escape}");
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(noteMenuButton()).toHaveFocus();
  });

  test("closes on the system's back, the note still open; back again leaves the note", async () => {
    const { router } = await openVaultOf(["想法.md", "專案/搬家.md"], "/n/想法.md");
    await router.navigate({ to: "/n/$", params: { _splat: "專案/搬家.md" } });
    await userEvent.click(noteMenuButton());
    await expect.element(sheet()).toBeVisible();
    router.history.back();
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(noteMenuButton()).toHaveFocus();
    expect(addressOf(router)).toBe("/n/專案/搬家.md");
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/n/想法.md");
  });

  test("closed another way, it leaves nothing for back to go through", async () => {
    const { router } = await openVaultOf(["想法.md", "專案/搬家.md"], "/n/想法.md");
    await router.navigate({ to: "/n/$", params: { _splat: "專案/搬家.md" } });
    for (let time = 0; time < 2; time += 1) {
      await userEvent.click(noteMenuButton());
      await expect.element(sheet()).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.poll(sheetIsOpen).toBe(false);
      await expect.element(noteMenuButton()).toHaveFocus();
    }
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/n/想法.md");
  });
});

describe("the page behind the sheet", () => {
  test("stays where it was scrolled to, open and closed", async () => {
    const { vault, router } = await openVaultOf(["想法.md", "長.md"], "/n/想法.md");
    vault.writeOutside("長.md", "一行\n".repeat(200));
    await router.navigate({ to: "/n/$", params: { _splat: "長.md" } });
    await expect.poll(() => document.documentElement.scrollHeight).toBeGreaterThan(3000);
    window.scrollTo(0, 700);
    await userEvent.click(noteMenuButton());
    await expect.element(sheet()).toBeVisible();
    expect(scrollY).toBe(700);
    await userEvent.keyboard("{Escape}");
    await expect.poll(sheetIsOpen).toBe(false);
    // The router, told of a page, would scroll to the top once it is rendered.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(scrollY).toBe(700);
  });
});

describe("dragging the sheet", () => {
  test("down far enough closes it; let go before that, it goes back", async () => {
    await openMenu();
    const { top, bottom } = boxOf(sheet());
    await mouse.down(195, top + 8);
    await mouse.move(195, top + 20);
    await mouse.move(195, top + 40);
    expect(boxOf(sheet()).top).toBeCloseTo(top + 32, 0);
    // Held still before letting go: not a flick.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await mouse.move(195, top + 41);
    await mouse.up(195, top + 41);
    await expect.poll(() => boxOf(sheet()).top).toBe(top);
    await mouse.down(195, top + 8);
    await mouse.move(195, top + 30);
    await mouse.move(195, bottom - 20);
    await mouse.up(195, bottom - 20);
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(noteMenuButton()).toHaveFocus();
  });

  test("starting on an item chooses nothing", async () => {
    await openMenu();
    const { top } = boxOf(sheet());
    const start = boxOf(item("搬移到…"));
    await mouse.down(195, start.top + 8);
    await mouse.move(195, start.top + 20);
    await mouse.move(195, start.top + 30);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await mouse.move(195, start.top + 31);
    await mouse.up(195, start.top + 31);
    await expect.poll(() => boxOf(sheet()).top).toBe(top);
    expect(page.getByRole("combobox").query()).toBeNull();
  });

  test.runIf(inChromium)("a finger does it too, starting on an item", async () => {
    await emulateTouchScreen();
    await openMenu();
    const { bottom } = boxOf(sheet());
    const start = boxOf(item("改名"));
    await touchDrag({ x: 195, y: start.top + 10 }, { x: 195, y: bottom - 5 });
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(noteMenuButton()).toHaveFocus();
  });
});

describe("touch sizes", () => {
  test.runIf(inChromium)("the items are at least 44px high in the sheet", async () => {
    await emulateTouchScreen();
    await openMenu();
    for (const each of document.querySelectorAll("dialog[open] [role=menuitem]")) {
      expect(each.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
  });

  test.runIf(inChromium)(
    "so are a menu's items on a tablet, in the computer's layout",
    async () => {
      await showOnComputer();
      await emulateTouchScreen();
      await openVaultOf(["想法.md"], "/n/想法.md");
      await userEvent.click(noteMenuButton());
      await expect.element(item("改名")).toBeVisible();
      expect(sheet().query()).toBeNull();
      expect(boxOf(item("改名")).height).toBeGreaterThanOrEqual(44);
      expect(boxOf(noteMenuButton()).height).toBeGreaterThanOrEqual(44);
      expect(boxOf(noteMenuButton()).width).toBeGreaterThanOrEqual(44);
    },
  );

  test.runIf(inChromium)("text in a field is at least 16px", async () => {
    await emulateTouchScreen();
    await openMenu();
    await userEvent.click(item("搬移到…"));
    await expect.element(page.getByRole("combobox")).toHaveFocus();
    const field = page.getByRole("combobox").element();
    expect(Number.parseFloat(getComputedStyle(field).fontSize)).toBeGreaterThanOrEqual(16);
  });
});

describe("crossing 720px with a note open", () => {
  const editor = () => document.querySelector(".kushi-editor") ?? panic("no editor");
  const editorText = () => textsOf(".kushi-line").join("\n");

  test("keeps the editor: what is not saved yet, the caret and the undo history", async () => {
    const { vault } = await openVaultOf(["想法.md"], "/n/想法.md");
    const first = editor();
    await userEvent.click(page.getByRole("main").getByText("原本的"));
    await userEvent.keyboard("{Control>}{Home}{/Control}寫了一半");
    for (const resize of [showOnComputer, showOnPhone, showOnComputer, showOnPhone]) {
      await resize();
      await expect.poll(() => matchMedia("(width < 720px)").matches).toBe(resize === showOnPhone);
    }
    expect(editor()).toBe(first);
    expect(vault.textOf("想法.md")).toBe("原本的\n");
    await userEvent.keyboard("，接著寫");
    expect(editorText()).toBe("寫了一半，接著寫原本的\n");
    for (let step = 0; step < 10 && editorText() !== "原本的\n"; step += 1) {
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    }
    expect(editorText()).toBe("原本的\n");
  });

  test("a sheet open then is closed, and leaves nothing for back to go through", async () => {
    const { router } = await openVaultOf(["想法.md", "專案/搬家.md"], "/n/想法.md");
    await router.navigate({ to: "/n/$", params: { _splat: "專案/搬家.md" } });
    await userEvent.click(noteMenuButton());
    await expect.element(sheet()).toBeVisible();
    await showOnComputer();
    await expect.poll(sheetIsOpen).toBe(false);
    await expect.element(noteMenuButton()).toHaveFocus();
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/n/想法.md");
  });
});
