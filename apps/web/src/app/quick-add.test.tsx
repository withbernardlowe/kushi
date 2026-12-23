import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { VaultAccessFailed } from "@kushi/core/core/vault/index.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { inChromium } from "../editor/view/testing.ts";
import {
  addressOf,
  canBeTapped,
  emulateTouchScreen,
  openCommandPalette,
  renderApp,
  showFileTreeIn,
  showOnComputer,
  showOnPhone,
  textsOf,
  unmountApps,
  withHeldReads,
} from "./testing.tsx";
import { storedFile, storedTask, taskGroups, tasksFileText } from "./tasks/testing.ts";
import { compose } from "./typing-testing.ts";

const TASKS = ".kushi/tasks.json";

beforeEach(() => localStorage.clear());
afterEach(() => {
  unmountApps();
  vi.restoreAllMocks();
});

const vaultOf = (files: Readonly<Record<string, string>> = {}) =>
  createMemoryVault({ name: "筆記庫", files: { "想法.md": "# 想法\n", ...files } });

/** Opens the app at `path` on `vault`, the clock at Wednesday 23 December 2026 09:00. */
const openApp = async (path = "/", vault = vaultOf()) => {
  const clock = createManualClock(new Date(2026, 11, 23, 9, 0));
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  const { router } = await renderApp(path, source, { clock });
  return { vault, clock, router };
};

const quickAdd = () => page.getByRole("dialog", { name: "新增任務" });
const box = () => quickAdd().getByRole("textbox", { name: "新增任務" });
const editorText = () =>
  Array.from(document.querySelectorAll(".kushi-line"), (line) => line.textContent).join("\n");
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

/** One of the days to choose from, by what it says. */
const day = (name: string) => quickAdd().getByRole("button", { name, exact: true });
const field = () => page.getByLabelText("日期", { exact: true });

const pressShortcut = () => userEvent.keyboard("{ControlOrMeta>}{Shift>}k{/Shift}{/ControlOrMeta}");
const openQuickAdd = async () => {
  await pressShortcut();
  await expect.element(box()).toHaveFocus();
};

/** The tasks in the file, each its title and its day. */
const stored = (vault: MemoryVault) =>
  vault.textOf(TASKS) === undefined
    ? []
    : storedFile(vault).tasks.map((task) => [task.title, task.day]);

/** Opens a note, the caret after its `# `. */
const inNote = async (vault?: MemoryVault) => {
  const app = await openApp("/n/想法.md", vault);
  await expect.poll(editorText).toBe("# 想法\n");
  editor().focus();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  return app;
};

describe("adding a task from anywhere", () => {
  test("the shortcut, a title and Enter save it at once, and writing goes on where it was", async () => {
    const { vault, router } = await inNote();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館{Enter}");
    await expect.element(quickAdd()).not.toBeInTheDocument();
    // The clock has not moved: it did not wait for the autosave.
    await expect.poll(() => stored(vault)).toEqual([["訂旅館", null]]);
    await userEvent.keyboard("X");
    await expect.poll(editorText).toBe("# X想法\n");
    expect(addressOf(router)).toBe("/n/想法.md");
  });

  test("新增任務 in the command palette opens it, the focus going back past the palette", async () => {
    const { vault } = await inNote();
    await openCommandPalette();
    await userEvent.keyboard("新增任務{Enter}");
    await expect.element(box()).toHaveFocus();
    await userEvent.keyboard("訂旅館{Enter}");
    await expect.poll(() => stored(vault)).toEqual([["訂旅館", null]]);
    await userEvent.keyboard("X");
    await expect.poll(editorText).toBe("# X想法\n");
  });

  test.each(["Esc", "a click outside"])("%s closes it and adds nothing", async (how) => {
    const { vault, clock } = await inNote();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館");
    if (how === "Esc") await userEvent.keyboard("{Escape}");
    else await userEvent.click(document.body, { position: { x: 5, y: window.innerHeight - 5 } });
    await expect.element(quickAdd()).not.toBeInTheDocument();
    await userEvent.keyboard("X");
    await expect.poll(editorText).toBe("# X想法\n");
    clock.advance(1000);
    expect(stored(vault)).toEqual([]);
    // Opened again, it starts over.
    await openQuickAdd();
    await expect.element(box()).toHaveValue("");
  });

  test("a blank title adds nothing, and it stays open", async () => {
    const { vault } = await inNote();
    await openQuickAdd();
    await userEvent.keyboard("{Enter}  {Enter}");
    await expect.element(box()).toHaveFocus();
    expect(stored(vault)).toEqual([]);
  });

  test("the shortcut pressed again keeps what is typed", async () => {
    await openApp();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館");
    await pressShortcut();
    await expect.element(box()).toHaveValue("訂旅館");
  });

  test("one added before the tasks were read goes in with those there", async () => {
    const held = withHeldReads(vaultOf({ [TASKS]: tasksFileText([storedTask("寄草稿")]) }));
    const { vault } = await openApp("/", held.vault);
    held.hold();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館{Enter}");
    await expect.element(quickAdd()).not.toBeInTheDocument();
    held.releaseReads();
    await expect
      .poll(() => stored(vault))
      .toEqual([
        ["寄草稿", null],
        ["訂旅館", null],
      ]);
  });

  test("on the task page, it shows in its group at once", async () => {
    await openApp("/tasks", vaultOf({ [TASKS]: tasksFileText([storedTask("寄草稿")]) }));
    await expect.poll(taskGroups).toHaveLength(1);
    await openQuickAdd();
    await userEvent.keyboard("訂旅館");
    await userEvent.click(day("今天"));
    await userEvent.keyboard("{Enter}");
    await expect.element(quickAdd()).not.toBeInTheDocument();
    expect(taskGroups()).toEqual([
      ["今天", "1", [["訂旅館", "今天"]]],
      ["沒排日期", "1", [["寄草稿", "排日期"]]],
    ]);
  });
});

describe("back where the person was typing", () => {
  /** Opens Quick Add, adds a task or not, and types X. */
  const awayAndBack = async (end: string) => {
    await openQuickAdd();
    await userEvent.keyboard(`訂旅館${end}`);
    await expect.element(quickAdd()).not.toBeInTheDocument();
    await userEvent.keyboard("X");
  };

  test.each(["{Enter}", "{Escape}"])("a note's name half typed (%s)", async (end) => {
    const { router, vault } = await openApp("/n/想法.md");
    await userEvent.click(page.getByRole("textbox", { name: "筆記名稱" }));
    await userEvent.keyboard("{End}與計畫{ArrowLeft}");
    await awayAndBack(end);
    expect(textsOf(".note-name-field")).toEqual(["想法與計X畫"]);
    expect(addressOf(router)).toBe("/n/想法.md");
    expect(vault.textOf("想法.md")).toBe("# 想法\n");
    // Left for good, it renames as ever.
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/想法與計X畫.md");
  });

  test("a task's title half typed", async () => {
    await openApp("/tasks", vaultOf({ [TASKS]: tasksFileText([storedTask("寄草稿")]) }));
    await userEvent.click(page.getByRole("button", { name: "寄草稿，修改標題" }));
    await userEvent.keyboard("給編輯{ArrowLeft}");
    await awayAndBack("{Enter}");
    await expect
      .element(page.getByRole("textbox", { name: "任務的標題" }))
      .toHaveValue("寄草稿給編X輯");
  });

  test("a file's name in the file tree half typed", async () => {
    showFileTreeIn("筆記庫");
    await openApp();
    page.getByRole("treeitem", { name: "想法", exact: true }).element().focus();
    await userEvent.keyboard("{F2}靈感");
    await awayAndBack("{Escape}");
    await expect.element(page.getByRole("textbox", { name: "新的名稱" })).toHaveValue("靈感X.md");
  });

  test("a new task half typed on the task page", async () => {
    await openApp("/tasks");
    const input = page.getByRole("main").getByRole("textbox", { name: "新增任務" });
    await userEvent.click(input);
    await userEvent.keyboard("寄草稿{ArrowLeft}");
    await awayAndBack("{Enter}");
    await expect.element(input).toHaveValue("寄草X稿");
  });
});

describe("the day", () => {
  test("今天, 明天 and 下週一 are chosen with a click, and let go of with another", async () => {
    const { vault } = await openApp();
    for (const [name, title] of [
      ["今天", "甲"],
      ["明天", "乙"],
      ["下週一", "丙"],
    ] as const) {
      await openQuickAdd();
      await userEvent.click(day(name));
      await expect.element(day(name)).toHaveAttribute("aria-pressed", "true");
      await expect.element(box()).toHaveFocus();
      await userEvent.keyboard(`${title}{Enter}`);
      await expect.element(quickAdd()).not.toBeInTheDocument();
    }
    await openQuickAdd();
    await userEvent.click(day("今天"));
    await userEvent.click(day("今天"));
    await expect.element(day("今天")).toHaveAttribute("aria-pressed", "false");
    await userEvent.keyboard("丁{Enter}");
    await expect
      .poll(() => stored(vault))
      .toEqual([
        ["甲", "2026-12-23"],
        ["乙", "2026-12-24"],
        ["丙", "2026-12-28"],
        ["丁", null],
      ]);
  });

  test("by keyboard alone: Tab to a day, Space chooses it, Enter adds", async () => {
    const { vault } = await openApp();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館{Tab}{Tab} ");
    await expect.element(box()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => stored(vault)).toEqual([["訂旅館", "2026-12-24"]]);
  });

  test("選日期… takes any other day by keyboard, and the button says it", async () => {
    const { vault } = await openApp();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館{Tab>4/}{Enter}");
    await expect.element(field()).toHaveFocus();
    // A key first: a value with none is taken for a day picked in the calendar.
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.fill(field(), "2026-12-30");
    await userEvent.keyboard("{Enter}");
    await expect.element(box()).toHaveFocus();
    await expect.element(day("12/30 週三")).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => stored(vault)).toEqual([["訂旅館", "2026-12-30"]]);
  });

  test("a day picked in the calendar goes at once, and is let go of with a click", async () => {
    const { vault } = await openApp();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館");
    const calendar = vi.spyOn(HTMLInputElement.prototype, "showPicker").mockReturnValue();
    await userEvent.click(day("選日期…"));
    await expect.element(field()).toHaveFocus();
    expect(calendar).toHaveBeenCalled();
    // As the calendar does it: the value, with no key pressed.
    await userEvent.fill(field(), "2026-12-30");
    await expect.element(box()).toHaveFocus();
    await userEvent.click(day("12/30 週三"));
    await expect.element(day("選日期…")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => stored(vault)).toEqual([["訂旅館", null]]);
  });

  test("Esc in the date field closes only that, the title still there", async () => {
    await openApp();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館{Tab>4/}{Enter}");
    await expect.element(field()).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(field()).not.toBeInTheDocument();
    await expect.element(day("選日期…")).toHaveFocus();
    await expect.element(box()).toHaveValue("訂旅館");
    await userEvent.keyboard("{Escape}");
    await expect.element(quickAdd()).not.toBeInTheDocument();
  });
});

// As quick-switcher.test.tsx has them for the quick switcher, whose way with an input method is the model.
describe("with an input method", () => {
  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("its Enter or Esc (%s) is its own, not Quick Add's", async (_, composing) => {
    const { vault } = await openApp();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館");
    for (const key of ["Enter", "Escape"]) {
      box()
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...composing }));
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(box()).toHaveValue("訂旅館");
    expect(stored(vault)).toEqual([]);
  });

  /** A key an input method takes while composing, as the browser is told of it. */
  const imeKey = async (code: string, keyCode: number) => {
    await cdp().send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Process",
      code,
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    });
    await cdp().send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: code,
      code,
      windowsVirtualKeyCode: keyCode,
    });
  };

  // A composition over CDP (docs/agents/editor-input.md): only Chromium.
  test.runIf(inChromium)(
    "while composing, Enter adds nothing and Esc closes nothing; after it, Enter adds",
    async () => {
      const { vault } = await openApp();
      await openQuickAdd();
      await userEvent.keyboard("訂");
      await compose("ㄌㄩˇ");
      await expect.element(box()).toHaveValue("訂ㄌㄩˇ");
      await imeKey("Enter", 13);
      await imeKey("Escape", 27);
      await expect.element(box()).toHaveValue("訂ㄌㄩˇ");
      expect(stored(vault)).toEqual([]);
      await cdp().send("Input.insertText", { text: "旅" });
      await expect.element(box()).toHaveValue("訂旅");
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => stored(vault)).toEqual([["訂旅", null]]);
    },
  );

  test.runIf(inChromium)("once the composition is over, Esc closes it", async () => {
    const { vault } = await openApp();
    await openQuickAdd();
    await compose("ㄌㄩˇ");
    await cdp().send("Input.insertText", { text: "旅" });
    await expect.element(box()).toHaveValue("旅");
    await userEvent.keyboard("{Escape}");
    await expect.element(quickAdd()).not.toBeInTheDocument();
    expect(stored(vault)).toEqual([]);
  });

  test.runIf(inChromium)("the shortcut does nothing while composing in the editor", async () => {
    await inNote();
    await compose("ㄌㄩˇ");
    await expect.poll(editorText).toBe("# ㄌㄩˇ想法\n");
    await cdp().send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "K",
      code: "KeyK",
      modifiers: 2 + 8,
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(quickAdd()).not.toBeInTheDocument();
    await cdp().send("Input.insertText", { text: "旅" });
    await expect.poll(editorText).toBe("# 旅想法\n");
    await openQuickAdd();
  });
});

describe("while tasks cannot be changed", () => {
  const reason = () => quickAdd().getByRole("alert").query()?.textContent;
  const NEWER = tasksFileText([storedTask("寄草稿")], { version: 2 });

  test.each([
    ["of a newer version", NEWER, "現在只能看。更新 Kushi 之後就能修改。"],
    ["that cannot be read", "{", "讀不懂任務檔案「.kushi/tasks.json」"],
  ])(
    "for a file %s, the shortcut and the palette say why, and nothing is added",
    async (_, file, why) => {
      const { vault, clock } = await inNote(vaultOf({ [TASKS]: file }));
      await openQuickAdd();
      await expect.poll(reason).toContain(why);
      await expect.element(day("今天")).not.toBeInTheDocument();
      await userEvent.keyboard("訂旅館{Enter}");
      await expect.element(quickAdd()).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(quickAdd()).not.toBeInTheDocument();
      await openCommandPalette();
      await userEvent.keyboard("新增任務{Enter}");
      await expect.poll(reason).toContain(why);
      await userEvent.keyboard("{Escape}X");
      await expect.poll(editorText).toBe("# X想法\n");
      clock.advance(1000);
      expect(vault.textOf(TASKS)).toBe(file);
    },
  );

  test("a file found out of reach while typing keeps what is typed; 再試一次 has it added", async () => {
    const memory = vaultOf({ [TASKS]: tasksFileText([storedTask("寄草稿")]) });
    let offline = true;
    const held = withHeldReads({
      ...memory,
      readNote: async (path) =>
        offline && path === TASKS
          ? err(new VaultAccessFailed(new Error("offline")))
          : memory.readNote(path),
    });
    await openApp("/", held.vault);
    held.hold();
    await openQuickAdd();
    await userEvent.keyboard("訂旅館");
    held.releaseReads();
    await expect.poll(reason).toContain("沒辦法讀取任務。");
    await userEvent.keyboard("{Enter}");
    await expect.element(box()).toHaveValue("訂旅館");
    offline = false;
    await userEvent.click(quickAdd().getByRole("button", { name: "再試一次" }));
    await expect.element(day("今天")).toBeVisible();
    await expect.element(box()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => stored(memory))
      .toEqual([
        ["寄草稿", null],
        ["訂旅館", null],
      ]);
  });

  test("with no vault open, the shortcut says one is needed", async () => {
    await renderApp("/", fakeVaultSource({}));
    await expect.element(page.getByRole("status", { name: "通知" })).toBeInTheDocument();
    await pressShortcut();
    await expect.poll(() => textsOf(".notice-text")).toEqual(["打開筆記庫之後才能新增任務。"]);
    await expect.element(quickAdd()).not.toBeInTheDocument();
  });
});

describe("in the phone layout", () => {
  afterEach(showOnComputer);

  // A touch screen over CDP: only Chromium.
  test.runIf(inChromium)("it fits the narrowest phone, and a finger can hit each day", async () => {
    await showOnPhone(320, 640);
    await emulateTouchScreen();
    await openApp();
    await openQuickAdd();
    const { left, right } = quickAdd().element().getBoundingClientRect();
    expect([left, right]).toEqual([16, 304]);
    expect(document.documentElement.scrollWidth).toBe(320);
    for (const button of quickAdd().getByRole("button").elements()) {
      expect(canBeTapped(button)).toBe(true);
    }
  });
});
