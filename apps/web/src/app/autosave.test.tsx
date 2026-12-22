import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { mouse } from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { createMemoryServerVault, type MemoryServerVault } from "@kushi/core/sync/index.ts";
import { kushiServerVault } from "../adapters/kushi-server-vault.ts";
import {
  addressOf,
  asksToConfirmLeaving,
  renderApp,
  showFileTreeIn,
  unmountApps,
} from "./testing.tsx";

// Some of these look for files in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("日記本"));

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const diary = () =>
  createMemoryVault({
    name: "日記本",
    files: {
      "a.md": "# 甲\n",
      "b.md": "# 乙\r\n行尾空白   \r\n沒有結尾換行",
      "bom.md": "﻿# 有 BOM\n",
    },
  });

const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");

const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

/** `vault`, with each write held until the test lets it go, oldest first. */
const withHeldWrites = (vault: MemoryVault) => {
  const held: (() => void)[] = [];
  const heldVault: MemoryVault = {
    ...vault,
    writeNote: async (path, text, expected) => {
      await new Promise<void>((resolve) => held.push(resolve));
      return vault.writeNote(path, text, expected);
    },
  };
  return {
    vault: heldVault,
    heldWrites: () => held.length,
    releaseWrite: () => (held.shift() ?? panic("no write is held"))(),
  };
};

/** Opens `path` in an app on `vault`, with time that moves only when the test says. */
const openNote = async (vault: MemoryVault, path: string, shownText: string) => {
  const clock = createManualClock();
  const { router } = await renderApp(
    `/n/${path}`,
    fakeVaultSource({ start: { _tag: "Ready", vault } }),
    { clock },
  );
  await expect.poll(editorText).toBe(shownText);
  return { clock, router };
};

/** What the notices say, all together; empty when there are none. */
const noticeText = () =>
  Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("");

/** The button on a notice that says `label`. */
const noticeButton = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".notice button")).find(
    (button) => button.textContent === label,
  ) ?? panic(`no ${label} on screen`);

const retryButton = () => noticeButton("再試一次");

/** Moves the mouse a little, which ends immersion. */
const moveTheMouse = async () => {
  await mouse.move(300, 300);
  await mouse.move(310, 310);
};

/** Types `text` at the start of the note, just after the heading mark. */
const typeAtStart = async (text: string) => {
  await userEvent.click(editor());
  await userEvent.keyboard(`{ControlOrMeta>}{Home}{/ControlOrMeta}${text}`);
};

describe("autosave", () => {
  test("writes the note about a second after typing stops", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    await typeAtStart("新");
    await expect.poll(editorText).toBe("# 新甲\n");
    clock.advance(999);
    await Promise.resolve();
    expect(vault.textOf("a.md")).toBe("# 甲\n");
    clock.advance(1);
    await expect.poll(() => vault.textOf("a.md")).toBe("# 新甲\n");
  });

  test("writes the note it leaves at once when another note opens", async () => {
    const vault = diary();
    const { router } = await openNote(vault, "a.md", "# 甲\n");
    await typeAtStart("新");
    await expect.poll(editorText).toBe("# 新甲\n");
    await router.navigate({ to: "/n/$", params: { _splat: "b.md" } });
    await expect.poll(() => vault.textOf("a.md")).toBe("# 新甲\n");
  });

  test("changes only the bytes that were edited: line ends and spaces stay", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "b.md", "# 乙\n行尾空白   \n沒有結尾換行");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("b.md")).toBe("# 新乙\r\n行尾空白   \r\n沒有結尾換行");
  });

  test("keeps the BOM of a file that starts with one, out of the editor", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "bom.md", "# 有 BOM\n");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("bom.md")).toBe("\uFEFF# 新有 BOM\n");
  });

  test("a note only opened is never written", async () => {
    const vault = diary();
    const before = vault.versionOf("a.md");
    const { clock, router } = await openNote(vault, "a.md", "# 甲\n");
    await userEvent.click(editor());
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    clock.advance(5000);
    await router.navigate({ to: "/n/$", params: { _splat: "b.md" } });
    await expect.poll(editorText).toBe("# 乙\n行尾空白   \n沒有結尾換行");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vault.versionOf("a.md")).toEqual(before);
  });

  test("writes at once when the page is hidden", async () => {
    const vault = diary();
    await openNote(vault, "a.md", "# 甲\n");
    await typeAtStart("新");
    await expect.poll(editorText).toBe("# 新甲\n");
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockRestore();
    await expect.poll(() => vault.textOf("a.md")).toBe("# 新甲\n");
  });
});

describe("leaving the page", () => {
  test("asks to confirm while a change is not written, and not once it is", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    expect(asksToConfirmLeaving()).toBe(false);
    await typeAtStart("新");
    await expect.poll(editorText).toBe("# 新甲\n");
    expect(asksToConfirmLeaving()).toBe(true);
    clock.advance(1000);
    await expect.poll(() => vault.textOf("a.md")).toBe("# 新甲\n");
    await expect.poll(asksToConfirmLeaving).toBe(false);
  });

  test("keeps asking while a change could not be written", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    vault.failWrites(true);
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toContain("沒有存進去");
    expect(vault.textOf("a.md")).toBe("# 甲\n");
    expect(asksToConfirmLeaving()).toBe(true);
  });

  test("keeps asking for a note left while its change could not be written, until it is", async () => {
    const vault = diary();
    const { router } = await openNote(vault, "a.md", "# 甲\n");
    vault.failWrites(true);
    await typeAtStart("新");
    await expect.poll(editorText).toBe("# 新甲\n");
    await router.navigate({ to: "/n/$", params: { _splat: "b.md" } });
    await expect.poll(editorText).toBe("# 乙\n行尾空白   \n沒有結尾換行");
    expect(noticeText()).toBe("「a」沒有存進去。再試一次");
    expect(asksToConfirmLeaving()).toBe(true);
    vault.failWrites(false);
    await userEvent.click(retryButton());
    await expect.poll(() => vault.textOf("a.md")).toBe("# 新甲\n");
    await expect.poll(noticeText).toBe("");
    await expect.poll(asksToConfirmLeaving).toBe(false);
  });
});

describe("a note changed outside Kushi", () => {
  test("keeps both: the note gets the outside version, a conflict copy beside it gets Kushi's, and a notice says so", async () => {
    const vault = createMemoryVault({ name: "日記本", files: { "日記/散步.md": "# 散步\n" } });
    const { clock } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.writeOutside("日記/散步.md", "# 散步\n在 Obsidian 寫的\n");
    await typeAtStart("新");
    clock.advance(1000);
    const copy = "日記/散步（Kushi 衝突 12-10 09.05）.md";
    await expect.poll(() => vault.textOf(copy)).toBe("# 新散步\n");
    expect(vault.textOf("日記/散步.md")).toBe("# 散步\n在 Obsidian 寫的\n");
    await expect.poll(editorText).toBe("# 散步\n在 Obsidian 寫的\n");
    await moveTheMouse();
    await expect
      .poll(noticeText)
      .toBe(
        "「散步」在別的地方被改過，已載入新的版本。這裡的修改另存成「散步（Kushi 衝突 12-10 09.05）」。",
      );
    await expect
      .poll(() => document.querySelector(`.sidebar [data-entry-path="${copy}"]`))
      .not.toBeNull();
  });

  test("the notice goes away by itself after a few seconds", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    vault.writeOutside("a.md", "外面改的\n");
    await typeAtStart("新");
    clock.advance(1000);
    await moveTheMouse();
    await expect.poll(noticeText).toContain("在別的地方被改過");
    clock.advance(10_000);
    await expect.poll(noticeText).toBe("");
  });

  test("text typed while the conflict copy is being written goes into the copy too", async () => {
    const { vault, heldWrites, releaseWrite } = withHeldWrites(diary());
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    vault.writeOutside("a.md", "# 外面\n");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(heldWrites).toBe(1);
    await typeAtStart("一");
    await expect.poll(editorText).toBe("# 一新甲\n");
    releaseWrite();
    // The copy holds "# 新甲\n"; adding "一" to it is held in turn.
    await expect.poll(heldWrites).toBe(1);
    await typeAtStart("二");
    await expect.poll(editorText).toBe("# 二一新甲\n");
    releaseWrite();
    // "二" came during that write, so it goes into the copy before the editor swaps.
    await expect.poll(heldWrites).toBe(1);
    expect(editorText()).toBe("# 二一新甲\n");
    releaseWrite();
    await expect.poll(editorText).toBe("# 外面\n");
    expect(vault.textOf("a（Kushi 衝突 12-10 09.05）.md")).toBe("# 二一新甲\n");
  });

  test("goes on saving the outside version as it is edited", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    vault.writeOutside("a.md", "# 外面\n");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(editorText).toBe("# 外面\n");
    await typeAtStart("再");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("a.md")).toBe("# 再外面\n");
    expect(vault.textOf("a（Kushi 衝突 12-10 09.05）.md")).toBe("# 新甲\n");
  });
});

describe("notices while immersed", () => {
  test("the conflict notice waits until the mouse moves; a failed save shows at once", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    vault.writeOutside("a.md", "外面改的\n");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(editorText).toBe("外面改的\n");
    expect(noticeText()).toBe("");
    vault.failWrites(true);
    await typeAtStart("再");
    clock.advance(1000);
    await expect.poll(noticeText).toBe("「a」沒有存進去。再試一次");
    await moveTheMouse();
    await expect.poll(noticeText).toContain("在別的地方被改過");
  });
});

describe("a write that fails", () => {
  test("keeps the change on screen with a notice that stays, and 再試一次 writes it and takes the notice away", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    vault.failWrites(true);
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toBe("「a」沒有存進去。再試一次");
    clock.advance(60_000);
    expect(noticeText()).toBe("「a」沒有存進去。再試一次");
    expect(editorText()).toBe("# 新甲\n");
    vault.failWrites(false);
    await userEvent.click(retryButton());
    await expect.poll(() => vault.textOf("a.md")).toBe("# 新甲\n");
    await expect.poll(noticeText).toBe("");
  });

  test("is tried again with the next change, and the notice goes once it is written", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    vault.failWrites(true);
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toContain("沒有存進去");
    vault.failWrites(false);
    await typeAtStart("再");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("a.md")).toBe("# 再新甲\n");
    await expect.poll(noticeText).toBe("");
  });

  test("shows one notice for a note however often it fails", async () => {
    const vault = diary();
    const { clock } = await openNote(vault, "a.md", "# 甲\n");
    vault.failWrites(true);
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toContain("沒有存進去");
    await typeAtStart("再");
    clock.advance(1000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelectorAll(".notice")).toHaveLength(1);
  });
});

describe("a note over the size limit of a Kushi server", () => {
  // The server's limits made small, so a few characters go over: a note of 30 bytes at most.
  const limits = { attachment: 1_000, note: 30, unhashedUpload: 1_000 };
  const overLimit = "「a」超過 30 B 的上限，沒有存進去。刪掉一些內容就會再存。";

  /** Opens a.md, `# 甲\n`, in an app on a vault on a Kushi server with those limits. */
  const openOnServer = async () => {
    const server = createMemoryServerVault(
      { files: { "a.md": "# 甲\n", "b.md": "# 乙\n" } },
      { limits },
    );
    const clock = createManualClock();
    const { router } = await renderApp(
      "/n/a.md",
      fakeVaultSource({ start: { _tag: "Ready", vault: kushiServerVault("日記本", server) } }),
      { clock },
    );
    await expect.poll(editorText).toBe("# 甲\n");
    return { server, clock, router };
  };

  /** The text of a.md on the server. */
  const onServer = async (server: MemoryServerVault) => {
    const read = await server.read(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not on the server");
    const text = decodeUtf8(read.value.content);
    return text._tag === "Ok" ? text.value : panic("a.md is not text");
  };

  // Each character is 3 bytes of UTF-8: eleven of them take the note's 6 bytes past 30.
  const tooMuch = "一二三四五六七八九十百";

  test("keeps the change on screen with a danger notice that stays, and asks to confirm leaving", async () => {
    const { server, clock } = await openOnServer();
    await typeAtStart(tooMuch);
    clock.advance(1000);
    await expect.poll(noticeText).toBe(overLimit);
    expect(document.querySelector(".notice")?.getAttribute("data-tone")).toBe("danger");
    clock.advance(60_000);
    expect(noticeText()).toBe(overLimit);
    expect(editorText()).toBe(`# ${tooMuch}甲\n`);
    expect(await onServer(server)).toBe("# 甲\n");
    expect(asksToConfirmLeaving()).toBe(true);
  });

  test("is written once edits take it back under the limit, and the notice goes", async () => {
    const { server, clock } = await openOnServer();
    await typeAtStart(tooMuch);
    clock.advance(1000);
    await expect.poll(noticeText).toBe(overLimit);
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}");
    await expect.poll(editorText).toBe("# 一二三四五六七八甲\n");
    clock.advance(1000);
    await expect.poll(() => onServer(server)).toBe("# 一二三四五六七八甲\n");
    await expect.poll(noticeText).toBe("");
    await expect.poll(asksToConfirmLeaving).toBe(false);
  });

  test("closed, its name in the notice opens it again, the changes still there to cut down", async () => {
    const { server, clock, router } = await openOnServer();
    await typeAtStart(tooMuch);
    clock.advance(1000);
    await expect.poll(noticeText).toBe(overLimit);
    await router.navigate({ to: "/n/$", params: { _splat: "b.md" } });
    await expect.poll(editorText).toBe("# 乙\n");
    expect(noticeText()).toBe(overLimit);

    await userEvent.click(noticeButton("a"));

    await expect.poll(() => addressOf(router)).toBe("/n/a.md");
    await expect.poll(editorText).toBe(`# ${tooMuch}甲\n`);
    await typeAtStart("{Delete}{Delete}{Delete}");
    clock.advance(1000);
    await expect.poll(() => onServer(server)).toBe("# 四五六七八九十百甲\n");
    await expect.poll(noticeText).toBe("");
  });
});

describe("a note deleted or moved outside Kushi while it has changes", () => {
  const goneNotice = "「散步」已經不在原來的位置，可能被刪除或移動了。存回原處關閉";

  const walk = () =>
    createMemoryVault({
      name: "日記本",
      files: { "日記/散步.md": "# 散步\n", "b.md": "# 乙\n" },
    });

  /** `vault`, counting the writes Kushi tries. */
  const countingWrites = (vault: MemoryVault) => {
    let writes = 0;
    const counted: MemoryVault = {
      ...vault,
      writeNote: async (...args) => {
        writes += 1;
        return vault.writeNote(...args);
      },
      createNote: async (...args) => {
        writes += 1;
        return vault.createNote(...args);
      },
    };
    return { vault: counted, writes: () => writes };
  };

  const treeRow = (path: string) => document.querySelector(`.sidebar [data-entry-path="${path}"]`);

  test("keeps the changes on screen, with a warn notice that shows at once and stays", async () => {
    const vault = walk();
    const { clock } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.deleteOutside("日記/散步.md");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toBe(goneNotice);
    expect(document.querySelector(".notice")?.getAttribute("data-tone")).toBe("warn");
    clock.advance(60_000);
    expect(noticeText()).toBe(goneNotice);
    expect(editorText()).toBe("# 新散步\n");
    expect(asksToConfirmLeaving()).toBe(true);
  });

  test("tries no more writes until told what to do", async () => {
    const { vault, writes } = countingWrites(walk());
    const { clock } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.deleteOutside("日記/散步.md");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toBe(goneNotice);
    const tried = writes();
    await typeAtStart("再");
    clock.advance(1000);
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockRestore();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(writes()).toBe(tried);
    expect(vault.textOf("日記/散步.md")).toBeUndefined();
    expect(noticeText()).toBe(goneNotice);
  });

  test("存回原處 puts the note back where it was, with its folder, and goes on saving it", async () => {
    const vault = walk();
    const { clock } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.deleteOutside("日記/散步.md");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toBe(goneNotice);
    await userEvent.click(noticeButton("存回原處"));
    await expect.poll(() => vault.textOf("日記/散步.md")).toBe("# 新散步\n");
    await expect.poll(noticeText).toBe("");
    await expect.poll(() => treeRow("日記/散步.md")).not.toBeNull();
    await typeAtStart("再");
    clock.advance(1000);
    await expect.poll(() => vault.textOf("日記/散步.md")).toBe("# 再新散步\n");
    await expect.poll(asksToConfirmLeaving).toBe(false);
  });

  test("存回原處 keeps both when something is at that path again", async () => {
    const vault = walk();
    const { clock } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.deleteOutside("日記/散步.md");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toBe(goneNotice);
    vault.writeOutside("日記/散步.md", "# 搬回來的\n");
    await userEvent.click(noticeButton("存回原處"));
    await expect.poll(editorText).toBe("# 搬回來的\n");
    expect(vault.textOf("日記/散步.md")).toBe("# 搬回來的\n");
    expect(vault.textOf("日記/散步（Kushi 衝突 12-10 09.05）.md")).toBe("# 新散步\n");
    await moveTheMouse();
    await expect.poll(noticeText).toContain("在別的地方被改過");
    expect(noticeText()).not.toContain("已經不在原來的位置");
  });

  test("關閉 drops the changes and goes back to choosing a note", async () => {
    const { vault, writes } = countingWrites(walk());
    const { clock, router } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.deleteOutside("日記/散步.md");
    await typeAtStart("新");
    clock.advance(1000);
    await expect.poll(noticeText).toBe(goneNotice);
    const tried = writes();
    await userEvent.click(noticeButton("關閉"));
    await expect.poll(() => addressOf(router)).toBe("/");
    await expect.poll(() => document.body.textContent).toContain("從左邊選一篇筆記。");
    expect(noticeText()).toBe("");
    expect(asksToConfirmLeaving()).toBe(false);
    clock.advance(60_000);
    expect(writes()).toBe(tried);
    expect(vault.textOf("日記/散步.md")).toBeUndefined();
  });

  test("found once the note is closed, the notice still comes; 關閉 only drops the changes", async () => {
    const vault = walk();
    const { router } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.deleteOutside("日記/散步.md");
    await typeAtStart("新");
    await expect.poll(editorText).toBe("# 新散步\n");
    await router.navigate({ to: "/n/$", params: { _splat: "b.md" } });
    await expect.poll(editorText).toBe("# 乙\n");
    await expect.poll(noticeText).toBe(goneNotice);
    expect(asksToConfirmLeaving()).toBe(true);
    await userEvent.click(noticeButton("關閉"));
    await expect.poll(noticeText).toBe("");
    expect(addressOf(router)).toBe("/n/b.md");
    expect(editorText()).toBe("# 乙\n");
    expect(asksToConfirmLeaving()).toBe(false);
  });

  test("found once the note is closed, 存回原處 puts it back", async () => {
    const vault = walk();
    const { router } = await openNote(vault, "日記/散步.md", "# 散步\n");
    vault.deleteOutside("日記/散步.md");
    await typeAtStart("新");
    await expect.poll(editorText).toBe("# 新散步\n");
    await router.navigate({ to: "/n/$", params: { _splat: "b.md" } });
    await expect.poll(noticeText).toBe(goneNotice);
    await userEvent.click(noticeButton("存回原處"));
    await expect.poll(() => vault.textOf("日記/散步.md")).toBe("# 新散步\n");
    await expect.poll(noticeText).toBe("");
    expect(asksToConfirmLeaving()).toBe(false);
  });
});
