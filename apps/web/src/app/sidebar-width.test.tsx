import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { createSampleVault, SAMPLE_NOTE_PATH } from "@kushi/core/core/vault/sample-vault.ts";
import { inChromium, mouse } from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  emulateTouchScreen,
  renderApp,
  showFileTreeIn,
  showOnComputer,
  showOnPhone,
  touchDrag,
  unmountApps,
} from "./testing.tsx";

afterEach(unmountApps);

const open = () =>
  renderApp(
    `/n/${SAMPLE_NOTE_PATH}`,
    fakeVaultSource({ start: { _tag: "Ready", vault: createSampleVault() } }),
  );

const edge = () => page.getByRole("separator", { name: "側欄寬度" });
const sidebar = () => page.getByRole("complementary").element().getBoundingClientRect();
const width = () => sidebar().width;
const menuButton = () => page.getByRole("button", { name: "側欄", exact: true });
/** Drags with the mouse from one x to another, `y` px down. */
const drag = async (from: number, to: number, y = 400) => {
  await mouse.down(from, y);
  await mouse.move(to, y);
  await mouse.up(to, y);
};

describe("dragging the sidebar's edge", () => {
  test("changes its width as the mouse moves, the main area with it", async () => {
    await open();
    expect(width()).toBe(240);
    await mouse.down(240, 400);
    await mouse.move(300, 420);
    await expect.poll(width).toBe(300);
    expect(page.getByRole("banner").element().getBoundingClientRect().left).toBe(300);
    await mouse.move(330, 420);
    await expect.poll(width).toBe(330);
    await mouse.up(330, 420);
    // Let go, the edge no longer follows.
    await mouse.move(400, 420);
    await userEvent.hover(edge());
    expect(width()).toBe(330);
  });

  test("stops at 200px and at 480px, still open", async () => {
    await open();
    await drag(240, 20);
    await expect.poll(width).toBe(200);
    await expect.element(menuButton()).toHaveAttribute("aria-expanded", "true");
    await drag(200, 900);
    await expect.poll(width).toBe(480);
  });

  test("can start up to 4px beside the line, over the top bar too", async () => {
    await open();
    await drag(243, 263, 10);
    await expect.poll(width).toBe(260);
    await drag(257, 277);
    await expect.poll(width).toBe(280);
  });

  test("shows a darker line and the resize cursor under the mouse and while dragging", async () => {
    await open();
    await mouse.move(700, 400);
    const line = () => getComputedStyle(edge().element(), "::after").backgroundColor;
    const plain = line();
    expect(getComputedStyle(edge().element()).cursor).toBe("col-resize");
    await mouse.move(240, 400);
    await expect.poll(line).not.toBe(plain);
    await mouse.down(240, 400);
    // Past the narrowest, the mouse is no longer over the line.
    await mouse.move(50, 400);
    await expect.poll(width).toBe(200);
    expect(line()).not.toBe(plain);
    await mouse.up(50, 400);
    await expect.poll(line).toBe(plain);
  });

  test("selects no text, and leaves the caret and the note as they were", async () => {
    await open();
    await expect.poll(() => document.querySelector(".kushi-editor-text")).not.toBeNull();
    const editor = document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor");
    await userEvent.click(editor);
    await userEvent.keyboard("{ArrowRight>3/}");
    const caret = () => {
      const { anchorNode, anchorOffset, isCollapsed } = getSelection() ?? panic("no selection");
      return { anchorNode, anchorOffset, isCollapsed };
    };
    const before = { caret: caret(), text: editor.textContent };
    expect(before.caret.isCollapsed).toBe(true);

    await mouse.down(240, 200);
    await mouse.move(420, 500);
    await expect.poll(width).toBe(420);
    expect(caret()).toEqual(before.caret);
    await mouse.up(420, 500);
    expect({ caret: caret(), text: editor.textContent }).toEqual(before);
    expect(document.activeElement).toBe(editor);
  });

  test.runIf(inChromium)("follows a finger", async () => {
    await emulateTouchScreen();
    await open();
    await touchDrag({ x: 240, y: 400 }, { x: 320, y: 440 });
    await expect.poll(width).toBe(320);
  });

  test("pressed twice, it goes back to 240px", async () => {
    await open();
    await drag(240, 400);
    await expect.poll(width).toBe(400);
    await userEvent.dblClick(edge());
    await expect.poll(width).toBe(240);
  });
});

describe("the sidebar's edge on the keyboard", () => {
  test("the arrows move it by 16px, Home and End to the ends, and it says where it is", async () => {
    await open();
    const says = (value: string) => expect.element(edge()).toHaveAttribute("aria-valuenow", value);
    await expect.element(edge()).toHaveAttribute("aria-orientation", "vertical");
    await expect.element(edge()).toHaveAttribute("aria-valuemin", "200");
    await expect.element(edge()).toHaveAttribute("aria-valuemax", "480");
    await says("240");

    edge().element().focus();
    await userEvent.keyboard("{ArrowRight}");
    await says("256");
    expect(width()).toBe(256);
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await says("224");
    await userEvent.keyboard("{End}");
    await says("480");
    expect(width()).toBe(480);
    await userEvent.keyboard("{ArrowRight}");
    await says("480");
    await userEvent.keyboard("{Home}");
    await says("200");
    expect(width()).toBe(200);
  });

  test("Tab reaches it from the sidebar's last button, with a focus ring", async () => {
    await open();
    page.getByRole("button", { name: "瀏覽目錄…" }).element().focus();
    await userEvent.tab();
    await expect.element(edge()).toHaveFocus();
    const { outlineStyle, outlineWidth } = getComputedStyle(edge().element());
    expect([outlineStyle, outlineWidth]).toEqual(["solid", "2px"]);
  });
});

describe("the sidebar's width is kept", () => {
  test("when the app is loaded again, in another vault and in the file tree", async () => {
    await open();
    await drag(240, 350);
    await expect.poll(width).toBe(350);
    unmountApps();

    showFileTreeIn("日記本");
    const vault = createMemoryVault({ name: "日記本", files: { "a.md": "" } });
    await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault } }));
    await expect.element(page.getByRole("navigation", { name: "目錄樹" })).toBeVisible();
    expect(width()).toBe(350);
  });

  test("while the sidebar is closed, when there is no edge", async () => {
    await open();
    await drag(240, 350);
    await expect.poll(width).toBe(350);
    await userEvent.click(menuButton());
    await expect.element(edge()).not.toBeInTheDocument();
    await userEvent.click(menuButton());
    await expect.element(edge()).toBeVisible();
    expect(width()).toBe(350);
  });

  test("while the window is too narrow for it, though what is shown is half the window", async () => {
    await open();
    await drag(240, 460);
    await expect.poll(width).toBe(460);
    await page.viewport(800, 800);
    await expect.poll(width).toBe(400);
    await expect.element(edge()).toHaveAttribute("aria-valuemax", "400");
    await expect.element(edge()).toHaveAttribute("aria-valuenow", "400");
    // Pushed on at its widest, it does not move, nor is less kept.
    await drag(400, 500);
    edge().element().focus();
    await userEvent.keyboard("{ArrowRight}{End}");
    await showOnComputer();
    await expect.poll(width).toBe(460);
  });

  test("through a press on the edge that trembles but does not drag", async () => {
    localStorage.setItem("kushi-sidebar-width", "460");
    await open();
    await page.viewport(800, 800);
    await expect.poll(width).toBe(400);
    await mouse.down(400, 400);
    await mouse.move(398, 401);
    await mouse.up(398, 401);
    await showOnComputer();
    await expect.poll(width).toBe(460);
  });

  test("across the phone layout, which has no edge", async () => {
    await open();
    await drag(240, 350);
    await expect.poll(width).toBe(350);
    await showOnPhone();
    await expect.element(edge()).not.toBeInTheDocument();
    await showOnComputer();
    await expect.element(edge()).toBeVisible();
    expect(width()).toBe(350);
  });

  test.for(["", "wide", "-300", "199", "481", "Infinity", "NaN"])(
    "but not when what is stored is no width: %j",
    async (stored) => {
      localStorage.setItem("kushi-sidebar-width", stored);
      await open();
      expect(width()).toBe(240);
    },
  );

  test("only until the app is closed when storage is unavailable", async () => {
    const blocked = () => {
      // oxlint-disable-next-line kushi/no-throw -- simulates blocked site data
      throw new DOMException("blocked", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    onTestFinished(() => void vi.restoreAllMocks());
    await open();
    expect(width()).toBe(240);
    await drag(240, 300);
    await expect.poll(width).toBe(300);
  });
});

test.for(["a mouse", "a finger"])(
  "at 200px the buttons at the bottom fit, for %s",
  async (pointer, { skip }) => {
    if (pointer === "a finger") {
      skip(!inChromium, "touch is emulated in Chromium only");
      await emulateTouchScreen();
    }
    localStorage.setItem("kushi-sidebar-width", "200");
    await open();
    expect(width()).toBe(200);
    const box = (name: string) =>
      page.getByRole("button", { name }).element().getBoundingClientRect();
    const [add, browse] = [box("新增筆記"), box("瀏覽目錄…")];
    expect(add.left).toBeGreaterThanOrEqual(8);
    expect(browse.left).toBeGreaterThanOrEqual(add.right);
    expect(browse.right).toBeLessThanOrEqual(192);
    expect(browse.height).toBe(add.height);
  },
);
