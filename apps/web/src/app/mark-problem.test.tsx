// 標記問題… (Dialog in docs/design-system.md): the dialog, its texts and what
// it marks. That a marker reaches the server is in diagnostics.test.tsx.
import { afterEach, describe, expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { type Diagnostics, noDiagnostics } from "../adapters/diagnostics.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { kushiServerVault } from "../adapters/kushi-server-vault.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { parseMarkerCode } from "@kushi/core/sync/diagnostics/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { inChromium } from "../editor/view/testing.ts";
import {
  addressOf,
  canBeTapped,
  emulateTouchScreen,
  openCommandPalette,
  renderApp,
  showKeyboard,
  showOnPhone,
  textsOf,
  unmountApps,
} from "./testing.tsx";

afterEach(() => {
  unmountApps();
  vi.restoreAllMocks();
});

const CODE = parseMarkerCode("K7M-3QX") ?? panic("a marker's code");
const SENT_AS_IS = "這句話會原樣送出。筆記內容和檔名不會。";

const asking = () => page.getByRole("dialog", { name: "標記問題", exact: true });
const marked = () => page.getByRole("dialog", { name: "已標記", exact: true });
const box = () => page.getByRole("textbox", { name: "剛才發生了什麼？（可以不寫）" });
const button = (name: string) => page.getByRole("button", { name, exact: true });
const code = () => page.getByRole("status", { name: "編號" });

/** Chooses 標記問題… in the vault menu, in either layout. */
const choose = async () => {
  await userEvent.click(button("日記本"));
  await userEvent.click(page.getByRole("menuitem", { name: "標記問題…", exact: true }));
};

/** Opens a vault on a server, and 標記問題… from its menu; `marks` is what was marked. */
const openDialog = async (waiting: Promise<boolean> = Promise.resolve(false)) => {
  const marks: string[] = [];
  const diagnostics: Diagnostics = {
    ...noDiagnostics,
    mark: (words) => {
      marks.push(words);
      return { code: CODE, waiting };
    },
  };
  const vault = kushiServerVault(
    "日記本",
    createMemoryServerVault({ files: { "a.md": "# 甲\n" } }),
  );
  const app = await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
    diagnostics,
  });
  await choose();
  await expect.element(asking()).toBeVisible();
  return { ...app, marks };
};

/** Has the clipboard take what is written to it, or refuse; gives what it took. */
const fakeClipboard = (refuses = false): string[] => {
  const written: string[] = [];
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => {
    if (refuses) return Promise.reject(new DOMException("refused", "NotAllowedError"));
    written.push(text);
  });
  return written;
};

describe("標記問題…", () => {
  test("asks what happened, the focus in the box, saying what is sent", async () => {
    await openDialog();
    await expect.element(box()).toHaveFocus();
    await expect.element(box()).toHaveAccessibleDescription(SENT_AS_IS);
    await expect.element(asking().getByText(SENT_AS_IS)).toBeVisible();
  });

  test("runs from the command palette too", async () => {
    await openDialog();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => asking().query()).toBeNull();
    await openCommandPalette();
    await userEvent.keyboard("標記問題{Enter}");
    await expect.element(box()).toHaveFocus();
  });

  test("marks what was written, and shows the code to copy", async () => {
    const written = fakeClipboard();
    const { marks } = await openDialog();
    await userEvent.keyboard("剛剛同步很慢");
    await userEvent.click(button("標記"));

    await expect.element(marked()).toBeVisible();
    expect(marks).toEqual(["剛剛同步很慢"]);
    expect(code().element().textContent).toBe("K7M-3QX");
    await expect
      .element(marked().getByText("把編號貼給 agent，就能查前後發生的事。7 天內有效。"))
      .toBeVisible();

    await expect.element(button("複製")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(button("已複製")).toHaveFocus();
    expect(written).toEqual(["K7M-3QX"]);

    await userEvent.click(button("關閉"));
    await expect.poll(() => marked().query()).toBeNull();
    // The next one starts over.
    await choose();
    await expect.element(box()).toHaveValue("");
    expect(marks).toHaveLength(1);
  });

  test("shows the code at once, and says the marker waits once it could not be sent", async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    await openDialog(promise);
    await userEvent.keyboard("{Enter}");
    await expect.element(code()).toHaveTextContent("K7M-3QX");
    await expect.element(marked().getByText("7 天內有效", { exact: false })).toBeVisible();
    resolve(true);
    await expect
      .element(marked().getByText("現在離線，連上之後會自動送出，送到之後 agent 才查得到。"))
      .toBeVisible();
    await expect.element(code()).toHaveTextContent("K7M-3QX");
  });

  test("Enter marks, with nothing written too", async () => {
    const { marks } = await openDialog();
    await userEvent.keyboard("{Enter}");
    await expect.element(marked()).toBeVisible();
    expect(marks).toEqual([""]);
  });

  test("selects the code when the browser refuses to copy it", async () => {
    fakeClipboard(true);
    await openDialog();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(button("複製"));
    await expect.poll(() => getSelection()?.toString()).toBe("K7M-3QX");
    await expect.element(button("複製")).toBeVisible();
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's Enter (%s) does not mark", async (_, composing) => {
    await openDialog();
    const enter = { key: "Enter", bubbles: true, cancelable: true };
    // What the browser submits a form on is the key's default action.
    const event = new KeyboardEvent("keydown", { ...enter, ...composing });
    expect(box().element().dispatchEvent(event)).toBe(false);
    expect(box().element().dispatchEvent(new KeyboardEvent("keydown", enter))).toBe(true);
  });

  // A composition over CDP (docs/agents/editor-input.md): only Chromium.
  test.runIf(inChromium)("Enter while composing is the IME's", async () => {
    const { marks } = await openDialog();
    await expect.element(box()).toHaveFocus();
    await cdp().send("Input.imeSetComposition", {
      text: "ㄇㄢˋ",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await cdp().send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Process",
      code: "Enter",
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    });
    await cdp().send("Input.insertText", { text: "慢" });
    await expect.element(box()).toHaveValue("慢");
    expect(marks).toEqual([]);
    await userEvent.keyboard("{Enter}");
    await expect.element(marked()).toBeVisible();
    expect(marks).toEqual(["慢"]);
  });

  test("取消, Esc and a click outside mark nothing", async () => {
    const { marks } = await openDialog();
    const leave = [
      () => userEvent.click(button("取消")),
      () => userEvent.keyboard("{Escape}"),
      () => userEvent.click(document.body, { position: { x: 5, y: 5 }, force: true }),
    ];
    for (const close of leave) {
      await userEvent.keyboard("寫到一半");
      await close();
      await expect.poll(() => asking().query()).toBeNull();
      await choose();
      await expect.element(box()).toHaveValue("");
    }
    expect(marks).toEqual([]);
  });

  test("is legible in the dark theme", async () => {
    document.documentElement.dataset["theme"] = "dark";
    await openDialog();
    await userEvent.keyboard("{Enter}");
    await expect.element(marked()).toBeVisible();
    const row = code().element().parentElement ?? panic("no row");
    // `label` and `ink` of the dark theme.
    expect(getComputedStyle(row).backgroundColor).toBe("rgb(48, 48, 48)");
    expect(getComputedStyle(code().element()).color).toBe("rgb(209, 209, 209)");
    delete document.documentElement.dataset["theme"];
  });
});

describe("標記問題… for a vault on this computer (本機模式)", () => {
  const STAYS_HERE =
    "這個筆記庫只在這台電腦上，所以不會送出，改成下載一個診斷檔。裡面有這句話，沒有筆記內容和檔名。";
  /** Opens 標記問題…; `files` is what was marked, each with a file asked for. */
  const openLocal = async () => {
    const files: string[] = [];
    const diagnostics: Diagnostics = {
      ...noDiagnostics,
      markInFile: async (words) => {
        files.push(words);
        return {
          name: "kushi-diagnostics-K7M-3QX.jsonl",
          type: "application/x-ndjson",
          text: "{}\n",
        };
      },
    };
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const vault = createMemoryVault({ name: "日記本", files: { "a.md": "# 甲\n" } });
    await renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault } }), { diagnostics });
    await choose();
    await expect.element(asking()).toBeVisible();
    return files;
  };

  test("says that nothing is sent, and its button downloads the diagnostic file", async () => {
    const files = await openLocal();
    await expect.element(box()).toHaveFocus();
    await expect.element(box()).toHaveAccessibleDescription(STAYS_HERE);
    await expect.element(button("標記")).not.toBeInTheDocument();
    await userEvent.keyboard("打開時停了好幾秒");
    await userEvent.click(button("下載診斷檔"));

    // No second step: a notice says it, and the dialog is gone.
    await expect.poll(() => page.getByRole("dialog").query()).toBeNull();
    await expect
      .element(page.getByText("已下載診斷檔「kushi-diagnostics-K7M-3QX.jsonl」。"))
      .toBeVisible();
    expect(files).toEqual(["打開時停了好幾秒"]);
  });

  test("取消 and Esc download nothing", async () => {
    const files = await openLocal();
    await userEvent.click(button("取消"));
    await expect.poll(() => asking().query()).toBeNull();
    await choose();
    await userEvent.keyboard("寫到一半{Escape}");
    await expect.poll(() => asking().query()).toBeNull();
    expect(files).toEqual([]);
  });
});

describe("標記問題… in the phone layout", () => {
  test("is a group of its own in the sheet, before 深色 and 版本", async () => {
    await showOnPhone();
    await openDialog();
    await userEvent.click(button("取消"));
    await userEvent.click(button("日記本"));
    await expect.element(page.getByRole("dialog", { name: "筆記庫選單" })).toBeVisible();
    expect(textsOf("dialog[open] :is([role=menuitem], hr)")).toEqual([
      "離線存取…",
      "活動紀錄",
      "切換筆記庫…",
      "",
      "標記問題…",
      "",
      "深色 關",
      expect.stringMatching(/^版本/),
    ]);
  });

  test("is at the top of the window, asking and marked", async () => {
    await showOnPhone();
    await openDialog();
    const top = () => page.getByRole("dialog").element().getBoundingClientRect().top;
    expect(top()).toBe(16);
    await userEvent.keyboard("{Enter}");
    await expect.element(marked()).toBeVisible();
    expect(top()).toBe(16);
  });

  test.runIf(inChromium)("its box and buttons can be tapped with the keyboard up", async () => {
    await showOnPhone();
    await emulateTouchScreen();
    await openDialog();
    for (const top of [0, 60]) {
      await showKeyboard(420, top);
      for (const each of [box(), button("取消"), button("標記")]) {
        expect(canBeTapped(each.element())).toBe(true);
        expect(each.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      }
    }
    await showOnPhone(390, 420);
    await expect.poll(() => canBeTapped(button("標記").element())).toBe(true);
  });

  test("the system's back closes it, marking nothing, and stays on the page", async () => {
    await showOnPhone();
    const { router, marks } = await openDialog();
    await userEvent.keyboard("寫到一半");
    router.history.back();
    await expect.poll(() => asking().query()).toBeNull();
    expect(addressOf(router)).toBe("/");
    expect(marks).toEqual([]);

    await choose();
    await userEvent.keyboard("{Enter}");
    await expect.element(marked()).toBeVisible();
    router.history.back();
    await expect.poll(() => marked().query()).toBeNull();
    expect(addressOf(router)).toBe("/");
  });
});
