// Opening the note an internal link (內部連結) points to: with the command key
// and a click on a computer, with a tap of a finger on a touch screen
// (LinkPreview in docs/design-system.md).
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { inChromium } from "../editor/view/testing.ts";
import {
  addressOf,
  emulateTouchScreen,
  renderApp,
  showOnPhone,
  touchDrag,
  touchTap,
  unmountApps,
} from "./testing.tsx";

afterEach(() => {
  vi.restoreAllMocks();
  unmountApps();
});

const FILES = {
  "甲.md":
    "見[[乙]]，或[[專案/丙#第一節|別名]]。\n沒有[[不存在]]的筆記，圖是[[圖.png]]。\n最後一行\n| [[乙\\|表格裡]] |\n回到[[#開頭]]",
  "乙.md": "乙的內容，再到[[丙]]。\n乙的最後一行",
  "專案/丙.md": "丙的內容\n",
  "圖.png": "",
};

const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const noteName = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const text = (shown: string) => page.getByRole("textbox").getByText(shown);
/** The link that shows `shown`; its source too, once it is expanded. */
const link = (shown: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(".kushi-link")).find((each) =>
    each.querySelector(".kushi-link-text")?.textContent?.includes(shown),
  ) ?? panic(`no link ${shown}`);
const expanded = (shown: string) => link(shown).hasAttribute("data-expanded");
/**
 * Puts the caret in the note with a click. The last line is clicked before:
 * in Firefox the click that brings the focus into a note leaves the caret on
 * the first line, wherever it was.
 */
const clickInNote = async (target: Parameters<typeof userEvent.click>[0]) => {
  await userEvent.click(text("最後一行"));
  await userEvent.click(target);
};
const notice = () => page.getByRole("status", { name: "通知" });
const commandClick = (shown: string) =>
  userEvent.click(link(shown), { modifiers: ["ControlOrMeta"] });

/** Opens 甲, with time that moves only when the test says, so nothing is written by itself. */
const openFirst = async (vault = createMemoryVault({ name: "筆記庫", files: FILES })) => {
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  const { router } = await renderApp("/n/甲.md", source, { clock: createManualClock() });
  await expect.element(text("最後一行")).toBeVisible();
  const read = async (path: string) => {
    const file = await vault.readNote(notePath(path));
    return file._tag === "Ok" ? file.value.text : file.error._tag;
  };
  return { vault, router, read };
};

describe("on a computer", () => {
  test("⌘/Ctrl+click opens the note the link points to, with what was typed written first", async () => {
    const { router, read } = await openFirst();
    await clickInNote(text("最後一行"));
    await userEvent.keyboard("{End}新的字");
    expect(await read("甲.md")).toBe(FILES["甲.md"]);
    await commandClick("乙");
    await expect.element(noteName("乙")).toBeVisible();
    await expect.element(text("乙的最後一行")).toBeVisible();
    expect(addressOf(router)).toBe("/n/乙.md");
    expect(await read("甲.md")).toBe(FILES["甲.md"].replace("最後一行", "最後一行新的字"));
  });

  test("a link with a path, a heading and an alias opens its note", async () => {
    const { router } = await openFirst();
    await commandClick("別名");
    await expect.element(text("丙的內容")).toBeVisible();
    expect(addressOf(router)).toBe("/n/專案/丙.md");
  });

  test("a link in a table, its alias after an escaped |, opens its note", async () => {
    const { router } = await openFirst();
    await commandClick("表格裡");
    await expect.element(text("乙的最後一行")).toBeVisible();
    expect(addressOf(router)).toBe("/n/乙.md");
  });

  test("a link to a heading in the same note stays, and says nothing", async () => {
    const { router } = await openFirst();
    await commandClick("開頭");
    expect(notice().element().textContent).toBe("");
    expect(addressOf(router)).toBe("/n/甲.md");
  });

  test("before the vault's files are listed, a link says to try again, and stays", async () => {
    const vault = createMemoryVault({ name: "筆記庫", files: FILES });
    const { router } = await openFirst({
      ...vault,
      listTree: () => new Promise(() => {}),
    });
    await commandClick("乙");
    await expect
      .element(notice().getByText("還沒列完筆記庫的檔案，等一下再點一次。"))
      .toBeVisible();
    expect(addressOf(router)).toBe("/n/甲.md");
  });

  test("a plain click only places the caret", async () => {
    const { router } = await openFirst();
    await clickInNote(link("乙"));
    await expect.poll(() => expanded("乙")).toBe(true);
    expect(document.activeElement).toBe(editor());
    expect(addressOf(router)).toBe("/n/甲.md");
  });

  test("back goes through the notes the links led from, one at a time", async () => {
    const { router } = await openFirst();
    await commandClick("乙");
    await expect.element(text("乙的最後一行")).toBeVisible();
    await commandClick("丙");
    await expect.element(text("丙的內容")).toBeVisible();
    router.history.back();
    await expect.element(text("乙的最後一行")).toBeVisible();
    router.history.back();
    await expect.element(text("最後一行")).toBeVisible();
    await expect.element(noteName("甲")).toBeVisible();
    expect(addressOf(router)).toBe("/n/甲.md");
  });

  test("a link to a note that is not there says so, stays, and creates nothing", async () => {
    const { vault, router, read } = await openFirst();
    const create = vi.spyOn(vault, "createNote");
    await commandClick("不存在");
    await expect.element(notice().getByText("找不到筆記「不存在」。")).toBeVisible();
    expect(addressOf(router)).toBe("/n/甲.md");
    expect(create).not.toHaveBeenCalled();
    expect(await read("不存在.md")).toBe("FileNotFound");
    // It is about this note's link, so it goes with the note.
    await commandClick("乙");
    await expect.element(text("乙的最後一行")).toBeVisible();
    expect(
      notice()
        .getByText(/找不到筆記/)
        .query(),
    ).toBeNull();
  });

  test("a link to a file that is not a note says Kushi cannot open it, and stays", async () => {
    const { router } = await openFirst();
    await commandClick("圖.png");
    await expect.element(notice().getByText("「圖.png」不是筆記，不能在這裡打開。")).toBeVisible();
    expect(addressOf(router)).toBe("/n/甲.md");
  });

  test.runIf(inChromium)("text still being composed is written too", async () => {
    const { read } = await openFirst();
    await clickInNote(text("最後一行"));
    await userEvent.keyboard("{End}");
    await cdp().send("Input.imeSetComposition", {
      text: "組字",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await commandClick("乙");
    await expect.element(text("乙的最後一行")).toBeVisible();
    expect(await read("甲.md")).toBe(FILES["甲.md"].replace("最後一行", "最後一行組字"));
  });
});

// The finger is what counts, not the width: a tablet's window is as wide as a computer's.
describe.runIf(inChromium).each([
  ["a phone", () => showOnPhone()],
  ["a tablet", async () => {}],
])("with a finger on %s", (_, show) => {
  const middle = (element: Element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return { x: (left + right) / 2, y: (top + bottom) / 2 };
  };
  const tap = (shown: string) => touchTap(middle(link(shown)));
  /** Long enough for what a tap leads to, had it been one. */
  const wait = () => new Promise((resolve) => setTimeout(resolve, 300));

  const openByTouch = async () => {
    await show();
    await emulateTouchScreen();
    return openFirst();
  };

  test("a tap opens the note, and the editor never gets the focus", async () => {
    const { router } = await openByTouch();
    let focused = 0;
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(".kushi-editor-text")) {
        focused += 1;
      }
    };
    document.addEventListener("focusin", onFocusIn);
    onTestFinished(() => document.removeEventListener("focusin", onFocusIn));
    await tap("乙");
    await expect.element(text("乙的最後一行")).toBeVisible();
    expect(addressOf(router)).toBe("/n/乙.md");
    expect(focused).toBe(0);
    await tap("丙");
    await expect.element(text("丙的內容")).toBeVisible();
    router.history.back();
    await expect.element(text("乙的最後一行")).toBeVisible();
    router.history.back();
    await expect.element(text("最後一行")).toBeVisible();
    expect(addressOf(router)).toBe("/n/甲.md");
  });

  test("a tap on a link to a note that is not there says so, and leaves the caret out", async () => {
    const { router, read } = await openByTouch();
    await tap("不存在");
    await expect.element(notice().getByText("找不到筆記「不存在」。")).toBeVisible();
    expect(addressOf(router)).toBe("/n/甲.md");
    expect(await read("不存在.md")).toBe("FileNotFound");
    expect(document.activeElement).not.toBe(editor());
  });

  test("dragging from a link or resting on it does not open it", async () => {
    const { router } = await openByTouch();
    const from = middle(link("乙"));
    await touchDrag(from, { x: from.x, y: from.y + 80 });
    await wait();
    expect(addressOf(router)).toBe("/n/甲.md");
    await touchTap(middle(link("乙")), 800);
    await wait();
    expect(addressOf(router)).toBe("/n/甲.md");
  });

  test("a tap beside a link places the caret; once in the link, a tap on it does too", async () => {
    const { router } = await openByTouch();
    const box = link("乙").getBoundingClientRect();
    // On 見, the character before the link, at its far side.
    await touchTap({ x: box.left - 13, y: (box.top + box.bottom) / 2 });
    await expect.poll(() => document.activeElement).toBe(editor());
    expect(expanded("乙")).toBe(false);
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => expanded("乙")).toBe(true);
    await userEvent.keyboard("{ArrowRight>2/}");
    await tap("乙");
    await wait();
    expect(addressOf(router)).toBe("/n/甲.md");
    expect(document.activeElement).toBe(editor());
    expect(expanded("乙")).toBe(true);
  });

  test("a tap that stops the page while it scrolls by itself opens nothing", async () => {
    const { router } = await openByTouch();
    document.dispatchEvent(new Event("scroll"));
    link("乙").dispatchEvent(touchEvent("touchstart", link("乙")));
    link("乙").dispatchEvent(touchEvent("touchend", link("乙")));
    await wait();
    expect(addressOf(router)).toBe("/n/甲.md");
  });
});

/** A touch event of one finger on `target`, for a moment the test cannot reach over CDP in time. */
const touchEvent = (type: "touchstart" | "touchend", target: Element) => {
  const touch = new Touch({ identifier: 0, target });
  return new TouchEvent(type, {
    bubbles: true,
    cancelable: true,
    touches: type === "touchstart" ? [touch] : [],
    changedTouches: [touch],
  });
};
