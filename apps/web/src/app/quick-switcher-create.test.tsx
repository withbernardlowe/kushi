import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("筆記庫"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

const notes = () =>
  createMemoryVault({
    name: "筆記庫",
    files: {
      "想法.md": "# 想法\n",
      "會議記錄 12-10.md": "# 會議\n",
      "日記/2026-12-10.md": "# 散步\n",
      "Today.md": "",
    },
  });

const switcher = () => page.getByRole("dialog", { name: "快速切換" });
const searchBox = () => switcher().getByRole("combobox");
/** Every option listed, as its text: a note's name and folder, or the create row's. */
const options = () =>
  Array.from(
    document.querySelectorAll("dialog[open] [role=option]"),
    (option) => option.textContent,
  );
/** The create row, while it is listed. */
const createRow = () => switcher().getByRole("option", { name: /^建立/ });
const chosenId = () => searchBox().element().getAttribute("aria-activedescendant");
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });

const openSwitcher = async () => {
  await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
  await expect.element(searchBox()).toHaveFocus();
};

describe("the row creating a note", () => {
  test("is listed last, after a separator, when no note has the name typed", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("會議");
    // A note's name holding it is not the same name.
    await expect.poll(options).toEqual(["會議記錄 12-10/", "建立〈會議〉/"]);
    await userEvent.keyboard("{Control>}a{/Control}散步");
    await expect.poll(options).toEqual(["建立〈散步〉/"]);
    expect(switcher().getByText("沒有相符的筆記").query()).toBeNull();
  });

  test("is listed when a note matches only without its punctuation and spaces", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("會議記錄1210");
    // Found by the search, yet another name: it can still be created.
    await expect.poll(options).toEqual(["會議記錄 12-10/", "建立〈會議記錄1210〉/"]);
  });

  test("is not listed with nothing typed", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await expect.poll(options).toHaveLength(4);
    expect(createRow().query()).toBeNull();
    await userEvent.keyboard("   ");
    expect(createRow().query()).toBeNull();
  });

  test("is not listed when a note has the name, in another case or width", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("想法");
    await expect.poll(options).toEqual(["想法/"]);
    await userEvent.keyboard("{Control>}a{/Control}today");
    await expect.poll(options).toEqual(["Today/"]);
    await userEvent.keyboard("{Control>}a{/Control}ＴＯＤＡＹ");
    await expect.poll(options).toEqual(["Today/"]);
  });

  test("says the folder the note goes in: the open note's, or the one typed", async () => {
    await renderApp("/n/日記/2026-12-10.md", ready(notes()));
    await expect.poll(editorText).toBe("# 散步\n");
    await openSwitcher();
    await userEvent.keyboard("今天");
    await expect.poll(options).toEqual(["建立〈今天〉日記"]);
    expect(createRow().element().querySelector(".quick-switcher-folder")?.textContent).toBe("日記");
    await userEvent.keyboard("{Control>}a{/Control}旅行/京都");
    await expect.poll(options).toEqual(["建立〈旅行/京都〉旅行"]);
  });

  test("is chosen with ↑↓ like any note", async () => {
    await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard("會議");
    await expect.poll(options).toHaveLength(2);
    await userEvent.keyboard("{ArrowDown}");
    expect(chosenId()).toBe(createRow().element().id);
    await expect.element(createRow()).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowUp}");
    expect(chosenId()).not.toBe(createRow().element().id);
  });

  test("cannot be chosen with a name the vault cannot take, and says why", async () => {
    const { router } = await renderApp("/", ready(notes()));
    await openSwitcher();
    await userEvent.keyboard(".隱藏");
    await expect.element(createRow()).toHaveAttribute("aria-disabled", "true");
    const problem = switcher().getByText("名稱不能以「.」開頭。");
    await expect.element(problem).toBeVisible();
    await expect
      .element(searchBox())
      .toHaveAttribute("aria-describedby", problem.element().getAttribute("id"));
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(chosenId()).toBeNull();
    // Playwright waits for an enabled element; the click is made anyway.
    await userEvent.click(createRow(), { force: true });
    await expect.element(switcher()).toBeVisible();
    expect(addressOf(router)).toBe("/");
    await userEvent.keyboard("{Control>}a{/Control}日記/");
    await expect.element(switcher().getByText("名稱不能是空白。")).toBeVisible();
  });
});

describe("creating a note from it", () => {
  test("Enter creates an empty note in the open note's folder and opens it, the caret at its start", async () => {
    const vault = notes();
    const { router } = await renderApp("/n/日記/2026-12-10.md", ready(vault));
    await expect.poll(editorText).toBe("# 散步\n");
    await openSwitcher();
    await userEvent.keyboard("今天{Enter}");
    await expect.poll(() => switcher().query()).toBeNull();
    await expect.poll(() => addressOf(router)).toBe("/n/日記/今天.md");
    expect(vault.textOf("日記/今天.md")).toBe("");
    await expect.poll(() => document.activeElement).toBe(editor());
    await userEvent.keyboard("X");
    await expect.poll(editorText).toBe("X");
    await expect.element(row("今天.md")).toBeVisible();
  });

  test("a click creates it, at the top with no note open, and the vault lists it", async () => {
    const vault = notes();
    const { router } = await renderApp("/", ready(vault));
    await openSwitcher();
    await userEvent.keyboard("散步");
    await userEvent.click(createRow());
    await expect.poll(() => addressOf(router)).toBe("/n/散步.md");
    expect(vault.textOf("散步.md")).toBe("");
    await expect.element(row("散步.md")).toBeVisible();
    // The link suggestions find it too.
    await expect.poll(() => document.activeElement).toBe(editor());
    await userEvent.keyboard("[[[[散");
    await expect
      .poll(() =>
        Array.from(
          document.querySelectorAll(".kushi-link-suggestions:popover-open [role=option]"),
          (option) => option.textContent,
        ),
      )
      .toContain("散步");
  });

  test("a path with `/` goes from the top, its missing folders created", async () => {
    const vault = notes();
    const { router } = await renderApp("/n/日記/2026-12-10.md", ready(vault));
    await expect.poll(editorText).toBe("# 散步\n");
    await openSwitcher();
    await userEvent.keyboard("旅行/京都/第一天{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/旅行/京都/第一天.md");
    expect(vault.textOf("旅行/京都/第一天.md")).toBe("");
    await expect.element(row("旅行")).toBeVisible();
    await expect.element(row("京都")).toBeVisible();
    await expect.element(row("第一天.md")).toBeVisible();
  });
});
