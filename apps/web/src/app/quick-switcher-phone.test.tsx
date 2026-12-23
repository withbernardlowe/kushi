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
  showOnComputer,
  showOnPhone,
  unmountApps,
} from "./testing.tsx";

beforeEach(() => showOnPhone());
afterEach(unmountApps);

/** Search (搜尋): the quick switcher over the whole phone's window. */
const search = () => page.getByRole("dialog", { name: "快速切換" });
const searchBox = () => search().getByRole("combobox");
const cancel = () => search().getByRole("button", { name: "取消" });
const searchIsOpen = () => search().query() !== null;
const options = () => Array.from(document.querySelectorAll("dialog[open] [role=option]"));
const boxOf = (element: Element) => element.getBoundingClientRect();
const part = (option: Element, name: string) =>
  option.querySelector(`.quick-switcher-${name}`) ?? panic(`no ${name} in the row`);

const FILES = ["專案/搬家/打包清單.md", "專案/露營/裝備清單.md", "想法.md"];

/** Opens a vault of `files` at 想法, and search over it. */
const openSearch = async (files: readonly string[] = FILES) => {
  const app = await openVaultOf(files, "/n/想法.md");
  await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
  await expect.element(searchBox()).toHaveFocus();
  return app;
};

describe("search in the phone layout", () => {
  test("covers the window, the focus in its box and 取消 at the box's right", async () => {
    await openSearch();
    const { left, top, width, height } = boxOf(search().element());
    expect({ left, top, width, height }).toEqual({ left: 0, top: 0, width: 390, height: 844 });
    expect(boxOf(cancel().element()).left).toBeGreaterThan(boxOf(searchBox().element()).right);
  });

  test("its box keeps its outline, and its ring while it has the focus", async () => {
    await openSearch();
    const style = getComputedStyle(searchBox().element());
    expect(style.borderStyle).toBe("solid");
    expect(style.outlineStyle).toBe("solid");
  });

  test("each row has its folder under the name", async () => {
    await openSearch();
    await userEvent.keyboard("清單");
    await expect.poll(() => options().length).toBe(3);
    for (const option of options()) {
      expect(boxOf(part(option, "folder")).top).toBeGreaterThanOrEqual(
        boxOf(part(option, "name")).bottom,
      );
    }
    expect(options().map((option) => part(option, "folder").textContent)).toEqual([
      "專案 / 搬家",
      "專案 / 露營",
      "/",
    ]);
  });

  test("a click on a note opens it and closes search", async () => {
    const { router } = await openSearch();
    await userEvent.click(search().getByRole("option", { name: /打包清單/ }));
    await expect.poll(() => addressOf(router)).toBe("/n/專案/搬家/打包清單.md");
    expect(searchIsOpen()).toBe(false);
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/n/想法.md");
    expect(searchIsOpen()).toBe(false);
  });

  test("取消 closes it, and leaves nothing for back to go through", async () => {
    const { router } = await openVaultOf(FILES, "/n/專案/露營/裝備清單.md");
    await router.navigate({ to: "/n/$", params: { _splat: "想法.md" } });
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await userEvent.click(cancel());
    await expect.poll(searchIsOpen).toBe(false);
    expect(addressOf(router)).toBe("/n/想法.md");
    router.history.back();
    await expect.poll(() => addressOf(router)).toBe("/n/專案/露營/裝備清單.md");
  });

  test("the system's back closes it, the note still open", async () => {
    const { router } = await openVaultOf(FILES, "/n/專案/露營/裝備清單.md");
    await router.navigate({ to: "/n/$", params: { _splat: "想法.md" } });
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(searchBox()).toHaveFocus();
    router.history.back();
    await expect.poll(searchIsOpen).toBe(false);
    expect(addressOf(router)).toBe("/n/想法.md");
  });

  test("the last row creates a note, and goes to it", async () => {
    const { router, vault } = await openSearch();
    await userEvent.keyboard("採買");
    await userEvent.click(search().getByRole("option", { name: /^建立〈採買〉/ }));
    await expect.poll(() => addressOf(router)).toBe("/n/採買.md");
    expect(vault.textOf("採買.md")).toBe("");
    expect(searchIsOpen()).toBe(false);
  });

  test("the window made wide, it is the computer's box again, what was typed kept", async () => {
    await openSearch();
    await userEvent.keyboard("清單");
    await showOnComputer();
    await expect.poll(() => boxOf(search().element()).width).toBe(560);
    await expect.element(cancel()).not.toBeInTheDocument();
    await expect.element(searchBox()).toHaveValue("清單");
    await expect.element(searchBox()).toHaveFocus();
  });
});

describe("with the keyboard up", () => {
  const MANY = ["想法.md", ...Array.from({ length: 12 }, (_, index) => `專案/清單 ${index}.md`)];
  /** The last row, the one creating a note, scrolled to. */
  const lastRow = () => {
    const last = options().at(-1) ?? panic("nothing listed");
    last.scrollIntoView({ block: "nearest" });
    return last;
  };

  test("every result can still be scrolled to and tapped, the box and 取消 in sight", async () => {
    await openSearch(MANY);
    await userEvent.keyboard("清單");
    await expect.poll(() => options().length).toBe(11);
    // iPhone also moves the visual viewport down; what is on the screen starts there.
    for (const top of [0, 60]) {
      await showKeyboard(480, top);
      expect(canBeTapped(lastRow())).toBe(true);
      expect(canBeTapped(searchBox().element())).toBe(true);
      expect(canBeTapped(cancel().element())).toBe(true);
    }
  });

  test("so it is where the browser makes the window itself smaller", async () => {
    await openSearch(MANY);
    await userEvent.keyboard("清單");
    await expect.poll(() => options().length).toBe(11);
    await showOnPhone(390, 480);
    await expect.poll(() => boxOf(search().element()).height).toBe(480);
    expect(canBeTapped(lastRow())).toBe(true);
    expect(canBeTapped(searchBox().element())).toBe(true);
  });
});

test.runIf(inChromium).for([390, 320])(
  "at %ipx wide, rows and 取消 are at least 44px high and nothing scrolls sideways",
  async (width) => {
    await showOnPhone(width, 640);
    await emulateTouchScreen();
    await openSearch([
      "想法.md",
      `專案/${"很長的目錄名稱".repeat(8)}/${"很長的名稱".repeat(8)}.md`,
    ]);
    await userEvent.keyboard("很長");
    await expect.poll(() => options().length).toBe(2);
    for (const each of [...options(), cancel().element()]) {
      expect(boxOf(each).height).toBeGreaterThanOrEqual(44);
      expect(boxOf(each).right).toBeLessThanOrEqual(width);
    }
    const list = search().getByRole("listbox").element();
    expect(list.scrollWidth).toBe(list.clientWidth);
    expect(search().element().scrollWidth).toBe(width);
  },
);
