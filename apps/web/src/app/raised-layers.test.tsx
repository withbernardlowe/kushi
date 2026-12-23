// What is chosen or hovered on raised paper (浮出層 in docs/design-system.md)
// stands out from it in the dark theme: the quick switcher, menus, the
// folder menu, link suggestions, 搬移到…, the bottom sheet and dialogs' buttons.
import { afterEach, beforeEach, describe, expect, onTestFinished, test } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { inChromium } from "../editor/view/testing.ts";
import {
  openCommandPalette,
  openVaultOf,
  segment,
  showOnPhone,
  unmountApps,
  vaultMenuButton,
} from "./testing.tsx";

/** The least contrast with the paper around it that is seen as a ground of its own; `label` has 1.06. */
const SEEN = 1.2;

const FILES = ["專案/搬家.md", "專案/露營.md", "想法.md"];

const useDark = () => {
  document.documentElement.dataset["theme"] = "dark";
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  delete document.documentElement.dataset["theme"];
  unmountApps();
  localStorage.clear();
});

/** The WCAG relative luminance of an opaque `rgb()` colour. */
const luminance = (color: string): number => {
  const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color) ?? panic(`not opaque: ${color}`);
  const [red = 0, green = 0, blue = 0] = channels.slice(1).map((channel) => {
    const part = Number(channel) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
const groundOf = (element: Element) => luminance(getComputedStyle(element).backgroundColor);

/**
 * The contrast of the ground of the first element matching `selector` with
 * that of the floating layer it is in; 0 while there is none.
 */
const contrastOf = (selector: string): number => {
  const element = document.querySelector(selector);
  if (element === null) return 0;
  const layer = element.closest("dialog, [popover]") ?? panic("not in a floating layer");
  const [dark = 0, light = 0] = [groundOf(element), groundOf(layer)].toSorted((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
};

const CHOSEN = "dialog[open] [role=option][aria-selected=true]";
const openSwitcher = () => userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
const openMoveDialog = async () => {
  await userEvent.click(page.getByRole("button", { name: "這篇筆記的選單" }));
  await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
};

describe("in the dark theme, what is chosen stands out from the raised paper", () => {
  beforeEach(useDark);

  test("in the quick switcher", async () => {
    await openVaultOf(FILES, "/n/想法.md");
    await openSwitcher();
    await expect.poll(() => contrastOf(CHOSEN)).toBeGreaterThanOrEqual(SEEN);
  });

  test("in the command palette", async () => {
    await openVaultOf(FILES, "/n/想法.md");
    await openCommandPalette();
    await expect.poll(() => contrastOf(CHOSEN)).toBeGreaterThanOrEqual(SEEN);
  });

  test("in 搬移到…", async () => {
    await openVaultOf(FILES, "/n/想法.md");
    await openMoveDialog();
    await expect.poll(() => contrastOf(CHOSEN)).toBeGreaterThanOrEqual(SEEN);
  });

  test("in a menu, the item focused or hovered", async () => {
    await openVaultOf(FILES, "/n/想法.md");
    vaultMenuButton().element().focus();
    await userEvent.keyboard("{Enter}");
    // Move by key: after a test that used the mouse, Firefox does not count the
    // focus given by the focus() above, or passed on from it, as :focus-visible.
    await userEvent.keyboard("{End}");
    await expect.poll(() => contrastOf("[role=menuitem]:focus")).toBeGreaterThanOrEqual(SEEN);
    await userEvent.hover(page.getByRole("menuitem", { name: "標記問題…" }));
    await expect.poll(() => contrastOf("[role=menuitem]:hover")).toBeGreaterThanOrEqual(SEEN);
  });

  test("in a folder's menu, the note open now", async () => {
    await openVaultOf(FILES, "/n/專案/搬家.md");
    await userEvent.click(segment("專案"));
    await expect
      .poll(() => contrastOf("[role=menuitem][aria-current=page]"))
      .toBeGreaterThanOrEqual(SEEN);
  });

  test("in the link suggestions", async () => {
    await openVaultOf(FILES, "/n/想法.md");
    await expect.poll(() => document.querySelector(".kushi-line")?.textContent).toBe("原本的");
    document.querySelector<HTMLElement>(".kushi-editor-text")?.focus();
    await userEvent.keyboard("[[[[");
    await expect
      .poll(() => contrastOf(".kushi-link-suggestions [role=option][aria-selected=true]"))
      .toBeGreaterThanOrEqual(SEEN);
  });

  test("in a bottom sheet, the note open now and the item focused", async () => {
    await showOnPhone();
    await openVaultOf(FILES, "/n/專案/搬家.md");
    await userEvent.click(page.getByRole("button", { name: /專案/ }));
    await expect
      .poll(() => contrastOf("dialog [role=menuitem][aria-current=page]"))
      .toBeGreaterThanOrEqual(SEEN);
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .poll(() => contrastOf("dialog [role=menuitem]:focus-visible"))
      .toBeGreaterThanOrEqual(SEEN);
  });

  test("on a dialog's button hovered", async () => {
    await openVaultOf(FILES, "/n/想法.md");
    await openMoveDialog();
    await userEvent.hover(page.getByRole("button", { name: "取消" }));
    await expect.poll(() => contrastOf("dialog[open] button:hover")).toBeGreaterThanOrEqual(SEEN);
  });
});

test.runIf(inChromium)("it stands out when the system is dark, no theme chosen", async () => {
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  onTestFinished(async () => {
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  });
  await openVaultOf(FILES, "/n/想法.md");
  await openSwitcher();
  await expect.poll(() => contrastOf(CHOSEN)).toBeGreaterThanOrEqual(SEEN);
});

test("it stands out in the light theme", async () => {
  await openVaultOf(FILES, "/n/想法.md");
  await openSwitcher();
  await expect.poll(() => contrastOf(CHOSEN)).toBeGreaterThanOrEqual(SEEN);
});
