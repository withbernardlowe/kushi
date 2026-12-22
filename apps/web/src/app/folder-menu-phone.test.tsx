// The menu of a folder in the breadcrumb (目錄的下拉) in the phone layout
// (MobileShell in docs/design-system.md): a Bottom Sheet with what is in the
// folder, to go down and up in.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { inChromium, mouse } from "../editor/view/testing.ts";
import {
  addressOf,
  comeBack,
  emulateTouchScreen,
  filterPathShown,
  openVaultOf,
  segment,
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

/** The first the last modified. */
const FILES = [
  "專案/企劃.md",
  "專案/Kushi/設計.md",
  "專案/Kushi/筆記/第二版/草稿.md",
  "專案/Kushi/筆記/想法.md",
  "專案/讀書會/書單.md",
];

/** The sheet of the folder `name`, the one its button is for. */
const sheet = (name: string) => page.getByRole("dialog", { name: `${name}的選單`, exact: true });
const anySheet = () => document.querySelector("dialog[open]");
const menu = (name: string) => page.getByRole("menu", { name: `${name}裡`, exact: true });
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
/** What the sheet lists, by name, the line at its top left out. */
const items = () => textsOf("dialog[open] [role=menuitem]:not(.folder-menu-caption)");
const boxOf = (target: { element: () => Element }) => target.element().getBoundingClientRect();
const closed = () => expect.poll(anySheet).toBeNull();

const openAt = async (note: string, folder: string, files: readonly string[] = FILES) => {
  const app = await openVaultOf(files, `/n/${note}`);
  await userEvent.click(segment(folder));
  await expect.element(sheet(folder)).toBeVisible();
  return app;
};

describe("the menu of a folder in the breadcrumb, in the phone layout", () => {
  test("opens a sheet with the folder's folders and notes, the note open marked", async () => {
    await openAt("專案/企劃.md", "專案");
    await expect.element(menu("專案")).toBeVisible();
    expect(items()).toEqual(["讀書會", "Kushi", "企劃.md"]);
    await expect.element(item("企劃.md")).toHaveAttribute("aria-current", "page");
    const { left, right, bottom } = boxOf(sheet("專案"));
    expect({ left, right, bottom }).toEqual({ left: 0, right: 390, bottom: 844 });
  });

  test("goes two folders down in the same sheet and back up, and a note chosen opens", async () => {
    const { router } = await openAt("專案/企劃.md", "專案");
    await userEvent.click(item("Kushi"));
    await expect.element(menu("Kushi")).toBeVisible();
    await userEvent.click(item("筆記"));
    await expect.element(menu("筆記")).toBeVisible();
    expect(items()).toEqual(["第二版", "想法.md"]);

    await userEvent.click(item("筆記裡，退回Kushi"));
    await expect.element(menu("Kushi")).toBeVisible();
    await expect.element(item("筆記")).toHaveFocus();
    await userEvent.click(item("Kushi裡，退回專案"));
    await expect.element(menu("專案")).toBeVisible();
    expect(items()).toEqual(["讀書會", "Kushi", "企劃.md"]);

    await userEvent.click(item("Kushi"));
    await userEvent.click(item("設計.md"));
    await expect.poll(() => addressOf(router)).toBe("/n/專案/Kushi/設計.md");
    await closed();
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/n/專案/企劃.md");
  });

  test("goes up from the note's own folder too, as far as the outermost", async () => {
    await openAt("專案/Kushi/設計.md", "Kushi");
    await userEvent.click(item("Kushi裡，退回專案"));
    await expect.element(menu("專案")).toBeVisible();
    await expect.element(item("Kushi")).toHaveFocus();
    expect(document.querySelector("button.folder-menu-caption")).toBeNull();
  });

  test("closes on a click outside and on the system's back, wherever it has gone", async () => {
    const { router } = await openAt("專案/企劃.md", "專案");
    await userEvent.click(item("Kushi"));
    await expect.element(menu("Kushi")).toBeVisible();
    await mouse.click(195, 100);
    await closed();
    await expect.element(segment("專案")).toHaveFocus();

    await userEvent.click(segment("專案"));
    await expect.element(menu("專案")).toBeVisible();
    await userEvent.click(item("Kushi"));
    await expect.element(menu("Kushi")).toBeVisible();
    router.history.back();
    await closed();
    await expect.element(segment("專案")).toHaveFocus();
    expect(addressOf(router)).toBe("/n/專案/企劃.md");
  });

  test("scrolls a long list in the sheet, the line at the top staying", async () => {
    const many = Array.from({ length: 25 }, (_, index) => `專案/${index + 1}.md`);
    await openAt("專案/1.md", "專案", [...many, "專案/Kushi/設計.md"]);
    expect(boxOf(sheet("專案")).top).toBeGreaterThanOrEqual(24);
    const caption = document.querySelector(".folder-menu-caption") ?? panic("no line at the top");
    const { top } = caption.getBoundingClientRect();
    const last = item("25.md").element();
    expect(last.getBoundingClientRect().top).toBeGreaterThan(844);
    await userEvent.wheel(item("1.md"), { delta: { y: 3000 } });
    await expect.poll(() => last.getBoundingClientRect().bottom).toBeLessThanOrEqual(844);
    expect(caption.getBoundingClientRect().top).toBe(top);

    // Another folder is shown from its top.
    await userEvent.click(item("Kushi"));
    await expect.element(menu("Kushi")).toBeVisible();
    await expect.element(item("設計.md")).toBeVisible();
  });

  test("its last row goes on to the list page, narrowed to the folder", async () => {
    const many = Array.from({ length: 31 }, (_, index) => `專案/${index + 1}.md`);
    const { router } = await openAt("專案/1.md", "專案", [...many, "想法.md"]);
    await userEvent.click(item("還有 1 篇"));
    await closed();
    await expect.poll(() => addressOf(router)).toBe("/");
    await expect.poll(filterPathShown).toEqual(["全部", "專案"]);
  });

  test("closes once the folder is gone, the focus back on the breadcrumb", async () => {
    const { vault } = await openAt("專案/企劃.md", "專案");
    for (const file of FILES) vault.deleteOutside(file);
    comeBack();
    await closed();
    await expect.element(segment("專案")).toHaveFocus();
  });

  test("is the menu under the folder again on a computer's window, and closed on the way", async () => {
    await openAt("專案/企劃.md", "專案");
    await showOnComputer();
    await closed();
    await userEvent.click(segment("專案"));
    await expect.element(menu("專案")).toBeVisible();
    expect(anySheet()).toBeNull();
    expect(document.querySelector(".folder-menu:popover-open")).not.toBeNull();

    await showOnPhone();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await showOnComputer();
    await expect.element(segment("專案")).toHaveAttribute("aria-expanded", "false");
  });

  test.runIf(inChromium)("what can be tapped in it is at least 44px high", async () => {
    await emulateTouchScreen();
    await openAt("專案/Kushi/設計.md", "Kushi");
    const rows = document.querySelectorAll("dialog[open] [role=menuitem]");
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  });
});
