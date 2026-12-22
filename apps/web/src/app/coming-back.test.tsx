import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { createSampleVault } from "@kushi/core/core/vault/sample-vault.ts";
import { VaultAccessFailed } from "@kushi/core/core/vault/vault.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, showFileTreeIn, unmountApps } from "./testing.tsx";

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("我的筆記", "日記本", "v"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

/** The window gets focus back, as when switching back to Kushi from another app. */
const focusBack = () => window.dispatchEvent(new FocusEvent("focus"));

/** The tab shows again, as when switching back to Kushi's tab. */
const shownAgain = () => {
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  visible.mockRestore();
};

/** Lets whatever the app does on its own (reads, renders) happen. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

const row = (name: string) => page.getByRole("treeitem", { name, exact: true });
const rowPaths = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(".sidebar [data-entry-path]"),
    (element) => element.dataset["entryPath"],
  );
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");
const noticeButton = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".notice button")).find(
    (button) => button.textContent === label,
  ) ?? panic(`no ${label} on screen`);

/** `vault`, counting its listings, with each listing after the first `free` held until let go. */
const withHeldListings = (vault: MemoryVault, free = 1) => {
  let listings = 0;
  const held: (() => void)[] = [];
  const heldVault: MemoryVault = {
    ...vault,
    listTree: async () => {
      listings += 1;
      if (listings > free) await new Promise<void>((resolve) => held.push(resolve));
      return vault.listTree();
    },
  };
  return {
    vault: heldVault,
    listings: () => listings,
    releaseListing: () => (held.shift() ?? panic("no listing is held"))(),
  };
};

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

/** Opens `path` in an app on `vault`, with time that moves only when the test says. */
const openNote = async (vault: MemoryVault, path: string, shownText: string) => {
  const clock = createManualClock();
  const { router } = await renderApp(`/n/${path}`, ready(vault), { clock });
  await expect.poll(editorText).toBe(shownText);
  return { clock, router };
};

describe("the file tree, coming back to Kushi", () => {
  test("is listed again when the tab shows again", async () => {
    const vault = createSampleVault();
    await renderApp("/", ready(vault));
    await expect.element(row("README.md")).toBeVisible();
    vault.writeOutside("從 Obsidian 來的.md", "# 新的\n");
    shownAgain();
    await expect.poll(rowPaths).toContain("從 Obsidian 來的.md");
  });

  test("forgets folders that are no longer there as open, in storage too", async () => {
    const vault = createMemoryVault({
      name: "日記本",
      files: { "日記/a.md": "", "專案/b.md": "" },
    });
    await renderApp("/", ready(vault));
    await userEvent.click(row("日記"));
    await userEvent.click(row("專案"));
    await expect.element(row("a.md")).toBeVisible();
    vault.deleteOutside("日記/a.md");
    focusBack();
    await expect.poll(rowPaths).toEqual(["專案", "專案/b.md"]);
    expect(localStorage.getItem("kushi-expanded-folders:日記本")).toBe(JSON.stringify(["專案"]));

    vault.writeOutside("日記/a.md", "");
    focusBack();
    await expect.element(row("日記")).toHaveAttribute("aria-expanded", "false");
  });

  test("stays as it was when the vault cannot be listed", async () => {
    const vault = createSampleVault();
    let fails = false;
    const failing: MemoryVault = {
      ...vault,
      listTree: async () =>
        fails ? err(new VaultAccessFailed("permission taken back")) : vault.listTree(),
    };
    await renderApp("/", ready(failing));
    await userEvent.click(row("日記"));
    await expect.element(row("2026-12-10.md")).toBeVisible();
    const before = rowPaths();
    fails = true;
    focusBack();
    await settle();
    expect(rowPaths()).toEqual(before);
    expect(noticeText()).toBe("");
  });

  test("is listed once when coming back fires again before the listing is done", async () => {
    const { vault, listings, releaseListing } = withHeldListings(createSampleVault());
    await renderApp("/", ready(vault));
    await expect.element(row("README.md")).toBeVisible();
    focusBack();
    shownAgain();
    focusBack();
    await settle();
    expect(listings()).toBe(2);
    releaseListing();
    await settle();
    focusBack();
    await expect.poll(listings).toBe(3);
    releaseListing();
  });
});

describe("the open note, coming back to Kushi", () => {
  const walk = () =>
    createMemoryVault({
      name: "日記本",
      files: { "日記/散步.md": "# 散步\n", "b.md": "# 乙\n" },
    });

  test("with no changes in Kushi, shows the version changed outside, without a notice or a copy", async () => {
    const vault = walk();
    const { clock } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.writeOutside("日記/散步.md", "# 散步\n在 Obsidian 寫的\n");
    focusBack();
    await expect.poll(editorText).toBe("# 散步\n在 Obsidian 寫的\n");
    clock.advance(60_000);
    await settle();
    expect(noticeText()).toBe("");
    expect(rowPaths().filter((path) => path?.includes("衝突"))).toEqual([]);
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}再寫");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("日記/散步.md")).toBe("# 散步\n在 Obsidian 寫的\n再寫");
  });

  test("checks the note when the tab shows again too", async () => {
    const vault = walk();
    await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.writeOutside("日記/散步.md", "# 散步\n改過\n");
    shownAgain();
    await expect.poll(editorText).toBe("# 散步\n改過\n");
  });

  test("keeps the caret on its line in the new version", async () => {
    const vault = createMemoryVault({ name: "v", files: { "a.md": "# 甲\n第二行\n第三行" } });
    await openNote(vault, "a.md", "# 甲\n第二行\n第三行");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}");
    vault.writeOutside("a.md", "# 甲\n第二行\n第三行改過\n第四行");
    focusBack();
    await expect.poll(editorText).toBe("# 甲\n第二行\n第三行改過\n第四行");
    await userEvent.keyboard("X");
    expect(editorText()).toBe("# 甲\n第二行\n第三行X改過\n第四行");
  });

  test("with the same text as the editor, keeps the editor as it is", async () => {
    const vault = walk();
    await openNote(vault, "日記/散步.md", "# 散步\n");
    const before = editor();
    vault.writeOutside("日記/散步.md", "# 散步\n");
    focusBack();
    await settle();
    expect(editor()).toBe(before);
  });

  test("with changes in Kushi, leaves them on screen; the save then keeps both", async () => {
    const vault = walk();
    const { clock } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.writeOutside("日記/散步.md", "# 散步\n在 Obsidian 寫的\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(editorText).toBe("# 新散步\n");
    focusBack();
    await settle();
    expect(editorText()).toBe("# 新散步\n");
    clock.advance(1000);
    await expect.poll(editorText).toBe("# 散步\n在 Obsidian 寫的\n");
    expect(vault.textOf("日記/散步（Kushi 衝突 12-10 09.05）.md")).toBe("# 新散步\n");
  });

  test("gone with no changes in Kushi: says so at once, with only 關閉, once the tree no longer lists it", async () => {
    const { vault, releaseListing } = withHeldListings(walk());
    const { router } = await openNote(vault, "日記/散步.md", "# 散步\n");
    await expect.poll(rowPaths).toContain("日記/散步.md");
    vault.deleteOutside("日記/散步.md");
    focusBack();
    await settle();
    expect(noticeText()).toBe("");
    releaseListing();
    await expect.poll(noticeText).toBe("「散步」已經不在原來的位置，可能被刪除或移動了。關閉");
    expect(rowPaths()).not.toContain("日記/散步.md");
    expect(document.querySelector(".notice")?.getAttribute("data-tone")).toBe("warn");
    await userEvent.click(noticeButton("關閉"));
    await expect.poll(() => addressOf(router)).toBe("/");
    expect(noticeText()).toBe("");
    expect(vault.textOf("日記/散步.md")).toBeUndefined();
  });

  test("gone with changes in Kushi: says so at once, with 存回原處 and 關閉", async () => {
    const vault = walk();
    await openNote(vault, "日記/散步.md", "# 散步\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    await expect.poll(editorText).toBe("# 新散步\n");
    vault.deleteOutside("日記/散步.md");
    focusBack();
    await expect
      .poll(noticeText)
      .toBe("「散步」已經不在原來的位置，可能被刪除或移動了。存回原處關閉");
    await userEvent.click(noticeButton("存回原處"));
    await expect.poll(() => vault.textOf("日記/散步.md")).toBe("# 新散步\n");
  });

  test("gone, then typed in: 存回原處 comes back to the notice", async () => {
    const vault = walk();
    const { clock } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.deleteOutside("日記/散步.md");
    focusBack();
    await expect.poll(noticeText).toBe("「散步」已經不在原來的位置，可能被刪除或移動了。關閉");
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}新");
    clock.advance(1000);
    await expect
      .poll(noticeText)
      .toBe("「散步」已經不在原來的位置，可能被刪除或移動了。存回原處關閉");
    await userEvent.click(noticeButton("存回原處"));
    await expect.poll(() => vault.textOf("日記/散步.md")).toBe("# 新散步\n");
  });
});
