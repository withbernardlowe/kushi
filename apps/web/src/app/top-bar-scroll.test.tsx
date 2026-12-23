// What the top bar says and draws as the page scrolls: the note's name once it
// has left the page, and the line (AppShell in docs/design-system.md).
import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { mouse } from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  addressOf,
  openVaultOf,
  renderApp,
  segment,
  showOnPhone,
  unmountApps,
} from "./testing.tsx";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";

afterEach(unmountApps);

const LONG = "一行\n".repeat(200);
const LONGER = "一行\n".repeat(300);

/** Opens the app on the note at `path`, in a vault with `files`, once its text shows. */
const openNote = async (path: string, files: Record<string, string>) => {
  const vault = createMemoryVault({ name: "筆記庫", files });
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  const { router } = await renderApp(`/n/${path}`, source);
  await expect.poll(() => document.querySelector(".kushi-line")).not.toBeNull();
  return { vault, router };
};

const topBar = () => page.getByRole("banner").element();
const breadcrumb = () => page.getByRole("navigation", { name: "麵包屑" });
const noteName = () => page.getByRole("heading", { level: 1 }).first().element();

/** The text the breadcrumb draws: what a pointer over it would be on. */
const drawn = (): string => {
  const nav = document.querySelector(".breadcrumb") ?? panic("no breadcrumb");
  const texts = document.createTreeWalker(nav, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { left, top, width, height } = range.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    if (width > 0 && node.parentElement?.contains(hit) === true) text += node.textContent;
  }
  return text.trim();
};

/** Whether the line under the top bar is drawn. */
const lined = () => {
  const { borderBottomColor, borderBottomWidth } = getComputedStyle(topBar());
  return borderBottomWidth === "1px" && borderBottomColor !== "rgba(0, 0, 0, 0)";
};

/** Scrolls the page until the note's name is `gap` under the top bar's lower edge. */
const scrollNameTo = (gap: number) =>
  scrollBy(
    0,
    noteName().getBoundingClientRect().bottom - topBar().getBoundingClientRect().bottom - gap,
  );

describe("the note's name in the top bar", () => {
  test("is there, without .md, only while the one on the page is all above it", async () => {
    await openNote("專案/設計.md", { "專案/設計.md": LONG });
    expect(drawn()).toBe("專案");
    const folder = segment("專案").element().getBoundingClientRect().left;

    scrollNameTo(4);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(drawn()).toBe("專案");

    scrollNameTo(-2);
    await expect.poll(drawn).toBe("專案 / 設計");
    expect(segment("專案").element().getBoundingClientRect().left).toBe(folder);

    scrollNameTo(4);
    await expect.poll(drawn).toBe("專案");
  });

  test("is all there is for a note at the root, once scrolled", async () => {
    await openNote("想法.md", { "想法.md": LONG });
    expect(drawn()).toBe("");
    scrollTo(0, 600);
    await expect.poll(drawn).toBe("想法");
  });

  test("is always said to a screen reader, as the current page", async () => {
    await openNote("專案/設計.md", { "專案/設計.md": LONG });
    const current = breadcrumb().getByRole("listitem").last();
    await expect.element(current).toHaveAttribute("aria-current", "page");
    expect(current.element().textContent).toBe("設計");
    scrollTo(0, 600);
    await expect.poll(drawn).toBe("專案 / 設計");
    await expect.element(current).toHaveAttribute("aria-current", "page");
    expect(current.element().textContent).toBe("設計");
  });

  test("goes when another note opens at its top, and is the new one's once that is scrolled", async () => {
    const { router } = await openNote("專案/設計.md", { "專案/設計.md": LONG, "想法.md": LONGER });
    scrollTo(0, 600);
    await expect.poll(drawn).toBe("專案 / 設計");
    await router.navigate({ to: "/n/$", params: { _splat: "想法.md" } });
    await expect.poll(() => noteName().textContent).toBe("想法");
    scrollTo(0, 0);
    await expect.poll(drawn).toBe("");
    expect(lined()).toBe(false);
    scrollTo(0, 600);
    await expect.poll(drawn).toBe("想法");
  });

  test("goes, with the line, when a short note opens in place of one scrolled", async () => {
    const { router } = await openNote("專案/設計.md", { "專案/設計.md": LONG, "短.md": "短\n" });
    scrollTo(0, 600);
    await expect.poll(lined).toBe(true);
    await router.navigate({ to: "/n/$", params: { _splat: "短.md" } });
    await expect.poll(() => noteName().textContent).toBe("短");
    await expect.poll(drawn).toBe("");
    await expect.poll(lined).toBe(false);
  });

  test("follows a rename", async () => {
    const { router } = await openNote("專案/設計.md", { "專案/設計.md": LONG });
    await userEvent.click(page.getByRole("textbox", { name: "筆記名稱" }));
    await userEvent.keyboard("{End}稿{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/專案/設計稿.md");
    await expect.poll(() => document.querySelector(".kushi-line")).not.toBeNull();
    // Typing the name faded the top bar out.
    await mouse.move(600, 300);
    await mouse.move(610, 310);
    scrollTo(0, 0);
    await expect.poll(drawn).toBe("專案");
    scrollTo(0, 600);
    await expect.poll(drawn).toBe("專案 / 設計稿");
  });

  test("follows the window made wider, its name then on fewer lines", async () => {
    const long = "很長的名稱".repeat(14);
    await page.viewport(740, 700);
    await openNote(`${long}.md`, { [`${long}.md`]: LONG });
    // The page stays where it is; the name's end comes up past the top bar.
    scrollNameTo(20);
    const { scrollY: there } = window;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(drawn()).toBe("");
    await page.viewport(1280, 700);
    scrollTo(0, there);
    await expect.poll(() => drawn()).toBe(long);
  });

  test("is there from the start on a page that does not say it", async () => {
    await openVaultOf(["想法.md"], "/n/專案/不在.md");
    await expect.element(page.getByText("找不到筆記")).toBeVisible();
    await expect.poll(drawn).toBe("專案 / 不在");
  });
});

describe("the line under the top bar", () => {
  test("is there once the page is scrolled at all, and nothing moves for it", async () => {
    await openNote("設計.md", { "設計.md": LONG });
    expect(lined()).toBe(false);
    const { height } = topBar().getBoundingClientRect();
    const top = noteName().getBoundingClientRect().top;
    scrollTo(0, 1);
    await expect.poll(lined).toBe(true);
    expect(topBar().getBoundingClientRect().height).toBe(height);
    expect(noteName().getBoundingClientRect().top).toBeCloseTo(top - 1, 1);
    scrollTo(0, 0);
    await expect.poll(lined).toBe(false);
  });

  test("never comes for a note too short to scroll", async () => {
    await openNote("短.md", { "短.md": "短\n" });
    scrollTo(0, 600);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrollY).toBe(0);
    expect(lined()).toBe(false);
    expect(drawn()).toBe("");
  });

  test("is there in the phone layout as before, scrolled or not", async () => {
    await showOnPhone();
    await openNote("設計.md", { "設計.md": LONG });
    expect(lined()).toBe(true);
  });
});
