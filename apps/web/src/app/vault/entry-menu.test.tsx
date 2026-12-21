import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import "../styles/tokens.css";
import "../styles/shell.css";
import { EntryMenu, type MenuAt, type MenuGroup, type MenuItem } from "./entry-menu.tsx";

const unmounts: (() => void)[] = [];

afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  document.body.replaceChildren();
});

const at: MenuAt = { target: { kind: "root" }, x: 10, y: 10 };

/** Renders the menu open with `groups`, beside a button that stands for the tree. */
const renderMenu = (groups: readonly MenuGroup[]) => {
  const closed: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <EntryMenu at={at} groups={groups} onClose={(target) => closed.push(target.kind)} />,
    ),
  );
  unmounts.push(() => act(() => root.unmount()));
  return { closed };
};

/** A test item that records being chosen in `chosen`. */
const item = (label: string, chosen: string[], extra: Partial<MenuItem> = {}): MenuItem => ({
  label,
  choose: () => chosen.push(label),
  ...extra,
});

const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
/** What the menu shows from top to bottom: item names, and `—` for each separator. */
const layout = () =>
  Array.from(document.querySelectorAll('[role="menuitem"], .menu-separator'), (element) =>
    element.getAttribute("role") === "menuitem" ? element.textContent : "—",
  );

describe("the file tree menu (右鍵選單)", () => {
  test("shows its groups apart, an empty group adding no separator", async () => {
    const chosen: string[] = [];
    renderMenu([[], [item("甲", chosen)], [], [item("乙", chosen), item("丙", chosen)], []]);
    await expect.element(menuItem("甲")).toHaveFocus();
    expect(layout()).toEqual(["甲", "—", "乙", "丙"]);
  });

  test("an item off offline is still listed and focusable, says why, and does nothing", async () => {
    const chosen: string[] = [];
    const { closed } = renderMenu([
      [item("甲", chosen, { off: "離線時無法改名" }), item("乙", chosen)],
    ]);
    const off = menuItem("甲");
    await expect.element(off).toHaveAttribute("aria-disabled", "true");
    await expect.element(off).toHaveAccessibleDescription("離線時無法改名");
    await expect.element(menuItem("乙")).not.toHaveAttribute("aria-disabled");
    // Forced: Playwright takes an aria-disabled item for not clickable.
    await userEvent.click(off, { force: true });
    expect(chosen).toEqual([]);
    expect(closed).toEqual([]);
    await userEvent.click(menuItem("乙"));
    expect(chosen).toEqual(["乙"]);
  });

  test("a reason two items share is written once", async () => {
    const chosen: string[] = [];
    renderMenu([[item("甲", chosen, { off: "離線" }), item("乙", chosen, { off: "離線" })]]);
    await expect.element(menuItem("乙")).toHaveAccessibleDescription("離線");
    expect(Array.from(document.querySelectorAll(".menu-note"), (note) => note.textContent)).toEqual(
      ["離線"],
    );
  });

  test("a danger item is in the danger colour", async () => {
    const chosen: string[] = [];
    renderMenu([[item("甲", chosen)], [item("刪除", chosen, { danger: true })]]);
    await expect.element(menuItem("刪除")).toBeVisible();
    const danger = getComputedStyle(document.documentElement).getPropertyValue("--danger").trim();
    const probe = document.createElement("span");
    probe.style.color = danger;
    document.body.append(probe);
    const colourOf = (name: string) =>
      getComputedStyle(menuItem(name).element() ?? panic("no item")).color;
    expect(colourOf("刪除")).toBe(getComputedStyle(probe).color);
    expect(colourOf("甲")).not.toBe(getComputedStyle(probe).color);
  });

  test("choosing an item closes the menu, focus going to what the item opens", async () => {
    const chosen: string[] = [];
    const { closed } = renderMenu([[item("甲", chosen)]]);
    await userEvent.click(menuItem("甲"));
    expect(chosen).toEqual(["甲"]);
    await expect.poll(() => menuItem("甲").query()).toBeNull();
    expect(closed).toEqual([]);
  });

  test("an item that opens nothing sends focus back to the tree once chosen", async () => {
    const chosen: string[] = [];
    const { closed } = renderMenu([[item("乙", chosen, { refocus: true })]]);
    await userEvent.click(menuItem("乙"));
    expect(chosen).toEqual(["乙"]);
    expect(closed).toEqual(["root"]);
  });

  test("Esc closes it, focus going back to the tree", async () => {
    const chosen: string[] = [];
    const { closed } = renderMenu([[item("甲", chosen)]]);
    await expect.element(menuItem("甲")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(closed).toEqual(["root"]);
    expect(chosen).toEqual([]);
  });

  test("an item's shortcut is shown after it", async () => {
    const chosen: string[] = [];
    renderMenu([[item("改名", chosen, { shortcut: "F2" })]]);
    await expect.element(page.getByRole("menuitem", { name: /改名/ })).toHaveTextContent("改名F2");
  });
});
