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
  asksToConfirmLeaving,
  chooseInVaultMenu,
  comeBack,
  openCommandPalette,
  renderApp,
  showOnPhone,
  textsOf,
  unmountApps,
} from "./testing.tsx";
import {
  storedFile,
  storedIn,
  storedTask,
  taskGroups,
  tasksFileText,
  taskTitles,
} from "./tasks/testing.ts";

const TASKS = ".kushi/tasks.json";

beforeEach(() => localStorage.clear());
afterEach(() => {
  unmountApps();
  vi.restoreAllMocks();
});

/** Opens the app at `path` with a vault of `files`, the clock at 23 December 2026 09:00. */
const openApp = async (files: Readonly<Record<string, string>> = {}, path = "/tasks") => {
  const clock = createManualClock(new Date(2026, 11, 23, 9, 0));
  const vault = createMemoryVault({ name: "筆記庫", files: { "想法.md": "# 想法\n", ...files } });
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  const { router } = await renderApp(path, source, { clock });
  return { vault, clock, router, source };
};

const input = () => page.getByRole("textbox", { name: "新增任務" });
/** Why the tasks cannot be changed, as the page says it. */
const problem = () => document.querySelector("main [role=alert]")?.textContent ?? "";

/** The titles in the tasks file, in its order. */
const storedTitles = (vault: MemoryVault) => storedFile(vault).tasks.map(({ title }) => title);

/** Types each title into the input, and Enter. */
const add = async (...names: readonly string[]) => {
  await userEvent.click(input());
  for (const name of names) await userEvent.keyboard(`${name}{Enter}`);
};

describe("getting to the task page", () => {
  test("任務 under 搜尋 in the sidebar opens it, and is then the current one", async () => {
    const { router } = await openApp({}, "/");
    const entry = page.getByRole("complementary").getByRole("link", { name: "任務" });
    expect(textsOf(".sidebar-head > .sidebar-entry").map((text) => text?.slice(0, 2))).toEqual([
      "搜尋",
      "任務",
    ]);
    expect(entry.element().getAttribute("aria-current")).toBeNull();
    const { left, right } = entry.element().getBoundingClientRect();
    const search = document
      .querySelector(".sidebar-head > .sidebar-entry")
      ?.getBoundingClientRect();
    expect([left, right]).toEqual([search?.left, search?.right]);
    await userEvent.click(entry);
    await expect.element(page.getByRole("heading", { name: "任務", level: 1 })).toBeVisible();
    expect(addressOf(router)).toBe("/tasks");
    await expect.element(entry).toHaveAttribute("aria-current", "page");
    expect(textsOf(".breadcrumb")).toEqual(["任務"]);
  });

  test("so does 任務 in the command palette", async () => {
    const { router } = await openApp({}, "/");
    await openCommandPalette();
    await userEvent.keyboard("任務{Enter}");
    await expect.element(page.getByRole("heading", { name: "任務", level: 1 })).toBeVisible();
    expect(addressOf(router)).toBe("/tasks");
  });
});

describe("adding tasks", () => {
  test("Enter adds one after another, the box empty and focused again; they are there after a reload", async () => {
    const { vault, clock, source } = await openApp();
    await add("訂旅館", "買票");
    expect(taskTitles()).toEqual(["買票", "訂旅館"]);
    await expect.element(input()).toHaveValue("");
    await expect.element(input()).toHaveFocus();
    clock.advance(1000);
    await expect.poll(() => vault.textOf(TASKS)).toBeDefined();
    unmountApps();
    await renderApp("/tasks", source, { clock });
    await expect.poll(taskTitles).toEqual(["買票", "訂旅館"]);
  });

  test("the file is made with the first task, in the format of the spec", async () => {
    const { vault, clock } = await openApp();
    await expect.element(input()).toBeVisible();
    clock.advance(5000);
    expect(vault.textOf(TASKS)).toBeUndefined();
    await add("訂旅館");
    clock.advance(1000);
    await expect.poll(() => vault.textOf(TASKS)).toBeDefined();
    const { id, changes } = storedFile(vault).tasks[0] ?? panic("no task in the file");
    const change = changes[0] ?? panic("the task has no change");
    expect(id).toMatch(/^t-.+/);
    expect(change.id).not.toBe("");
    const values = { title: "訂旅館", status: "open", day: null };
    const at = new Date(2026, 11, 23, 9, 0, 5).toISOString();
    expect(storedFile(vault)).toEqual({
      version: 1,
      tasks: [{ id, ...values, changes: [{ id: change.id, at, set: values }] }],
    });
  });

  test("a blank title adds nothing", async () => {
    const { vault, clock } = await openApp();
    await add("", "  ");
    clock.advance(1000);
    expect(taskTitles()).toEqual([]);
    expect(vault.textOf(TASKS)).toBeUndefined();
  });

  test.each([
    ["isComposing", { isComposing: true }],
    // Safari sends the composition's last keydown as keyCode 229 after compositionend.
    ["keyCode 229", { keyCode: 229 }],
  ])("an IME's Enter (%s) adds nothing", async (_, composing) => {
    await openApp();
    await userEvent.click(input());
    await userEvent.keyboard("訂旅館");
    input()
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...composing }));
    await expect.element(input()).toHaveValue("訂旅館");
    expect(taskTitles()).toEqual([]);
    await userEvent.keyboard("{Enter}");
    expect(taskTitles()).toEqual(["訂旅館"]);
  });

  // A composition over CDP (docs/agents/editor-input.md): only Chromium.
  test.runIf(inChromium)("Enter while composing is the IME's", async () => {
    await openApp();
    await userEvent.click(input());
    await cdp().send("Input.imeSetComposition", {
      text: "ㄌㄩˇ",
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
    await cdp().send("Input.insertText", { text: "旅" });
    await expect.element(input()).toHaveValue("旅");
    expect(taskTitles()).toEqual([]);
    await userEvent.keyboard("{Enter}");
    expect(taskTitles()).toEqual(["旅"]);
  });

  test("typing here does not fade the top bar", async () => {
    await openApp();
    await add("訂旅館");
    expect(document.querySelector(".top-bar")?.getAttribute("data-immersed")).toBe("false");
  });
});

test("tasks are in the group of their day, in order, each group with the number still open", async () => {
  await openApp({
    [TASKS]: tasksFileText([
      storedTask("整理舊照片", {}, "2026-12-01T01:00:00.000Z"),
      storedTask("找露營地點", {}, "2026-12-02T01:00:00.000Z"),
      storedTask("確認燈光", { day: "2026-12-28" }),
      storedTask("挑題目", { day: "2026-12-24" }),
      storedTask("列打包清單", { day: "2026-12-23" }),
      storedTask("回覆確認信", { day: "2026-12-21" }),
      storedTask("寄草稿", { day: "2026-12-23", status: "done" }),
      storedTask("打錯的", { deleted: true }),
    ]),
  });
  await expect.poll(taskGroups).toEqual([
    [
      "今天",
      "2",
      [
        ["回覆確認信", "12/21 過期"],
        ["列打包清單", "今天"],
      ],
    ],
    [
      "之後",
      "2",
      [
        ["挑題目", "明天"],
        ["確認燈光", "12/28 週一"],
      ],
    ],
    [
      "沒排日期",
      "2",
      [
        ["找露營地點", ""],
        ["整理舊照片", ""],
      ],
    ],
  ]);
  // The state of a task is said, not only drawn.
  await expect.element(page.getByRole("img", { name: "未完成" }).first()).toBeVisible();
});

test("a group with nothing in it is not shown", async () => {
  await openApp({ [TASKS]: tasksFileText([storedTask("確認燈光", { day: "2026-12-28" })]) });
  await expect.poll(() => taskGroups().map(([name]) => name)).toEqual(["之後"]);
});

describe("a file Kushi must not change", () => {
  test("one of a newer version can be looked at, and says to update Kushi", async () => {
    const text = JSON.stringify({ version: 2, tasks: [storedTask("訂旅館")] });
    const { vault, clock } = await openApp({ [TASKS]: text });
    await expect.poll(problem).toMatch(/更新 Kushi/);
    expect(taskTitles()).toEqual(["訂旅館"]);
    await expect.element(input()).not.toBeInTheDocument();
    clock.advance(5000);
    expect(vault.textOf(TASKS)).toBe(text);
  });

  test.each([
    ["not JSON", '{"version":1,', /不是完整的 JSON/],
    ["of another shape", '{"version":1,"tasks":[{"id":1}]}', /tasks\[0\]\.id/],
  ])(
    "one that is %s says why it cannot be read, and is used once it is mended",
    async (_, text, why) => {
      const { vault, clock } = await openApp({ [TASKS]: text });
      await expect.poll(problem).toMatch(why);
      await expect.element(input()).not.toBeInTheDocument();
      clock.advance(5000);
      expect(vault.textOf(TASKS)).toBe(text);
      vault.writeOutside(TASKS, tasksFileText([storedTask("訂旅館")]));
      await userEvent.click(page.getByRole("button", { name: "再試一次" }));
      await expect.poll(taskTitles).toEqual(["訂旅館"]);
      await expect.element(input()).toBeVisible();
    },
  );
});

describe("saving", () => {
  /** How many times the tasks file was written. */
  const writesTo = (vault: MemoryVault) => {
    const create = vi.spyOn(vault, "createNote");
    const write = vi.spyOn(vault, "writeNote");
    return () => create.mock.calls.length + write.mock.calls.length;
  };

  test("changes one after another are written once", async () => {
    const { vault, clock } = await openApp();
    const writes = writesTo(vault);
    await add("一", "二");
    clock.advance(900);
    await add("三");
    clock.advance(900);
    expect(writes()).toBe(0);
    clock.advance(100);
    await expect.poll(() => storedFile(vault).tasks).toHaveLength(3);
    expect(writes()).toBe(1);
  });

  test("leaving the page writes at once", async () => {
    const { vault } = await openApp();
    await add("訂旅館");
    await userEvent.click(document.querySelector(".note-list-row") ?? panic("no note in the list"));
    await expect.poll(() => vault.textOf(TASKS)).toContain("訂旅館");
  });

  test("so does hiding the tab", async () => {
    const { vault } = await openApp();
    await add("訂旅館");
    expect(asksToConfirmLeaving()).toBe(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => vault.textOf(TASKS)).toContain("訂旅館");
    expect(asksToConfirmLeaving()).toBe(false);
  });

  test("and switching vaults", async () => {
    const { vault } = await openApp();
    await add("訂旅館");
    await chooseInVaultMenu("切換筆記庫…");
    await expect.element(page.getByRole("button", { name: /開啟電腦上的目錄/ })).toBeVisible();
    expect(vault.textOf(TASKS)).toContain("訂旅館");
  });

  test("a write that fails says so, and 再試一次 writes it", async () => {
    const { vault, clock } = await openApp();
    vault.failWrites(true);
    await add("訂旅館");
    clock.advance(1000);
    await expect.element(page.getByText("任務的修改沒有存進去。")).toBeVisible();
    expect(taskTitles()).toEqual(["訂旅館"]);
    vault.failWrites(false);
    await userEvent.click(page.getByRole("button", { name: "再試一次" }));
    await expect.poll(() => vault.textOf(TASKS)).toContain("訂旅館");
    await expect.element(page.getByText("任務的修改沒有存進去。")).not.toBeInTheDocument();
  });
});

describe("the file changed by something else", () => {
  test("is not written over: what is there and what was added here are both kept", async () => {
    const { vault, clock } = await openApp({ [TASKS]: tasksFileText([storedTask("本來的")]) });
    await expect.poll(taskTitles).toEqual(["本來的"]);
    await add("這裡加的");
    const { tasks } = storedFile(vault);
    vault.changeBeforeNextWrite(
      TASKS,
      tasksFileText([...tasks, storedTask("別處加的")], { note: "留著" }),
    );
    clock.advance(1000);
    await expect.poll(() => storedTitles(vault)).toEqual(["本來的", "別處加的", "這裡加的"]);
    expect(storedFile(vault)["note"]).toBe("留著");
    await expect
      .poll(() => new Set(taskTitles()))
      .toEqual(new Set(["別處加的", "本來的", "這裡加的"]));
  });

  test("made by something else meanwhile, it is not written over either", async () => {
    const { vault, clock } = await openApp();
    await add("這裡加的");
    vault.writeOutside(TASKS, tasksFileText([storedTask("別處加的")]));
    clock.advance(1000);
    await expect.poll(() => storedTitles(vault)).toEqual(["別處加的", "這裡加的"]);
  });

  test.each([
    ["one that cannot be read", "壞了"],
    ["one of a newer version", '{"version":2,"tasks":[]}'],
  ])(
    "into %s, it is left alone, and the tasks as they are here go to a conflict copy",
    async (_, there) => {
      const { vault, clock } = await openApp({ [TASKS]: tasksFileText([storedTask("本來的")]) });
      await expect.poll(taskTitles).toEqual(["本來的"]);
      await add("這裡加的");
      vault.changeBeforeNextWrite(TASKS, there);
      const create = vi.spyOn(vault, "createNote");
      clock.advance(1000);
      const copy = ".kushi/tasks（Kushi 衝突 12-23 09.00）.json";
      await expect.element(page.getByText(`這裡的任務另存成「${copy}」`, { exact: false })).toBeVisible();
      expect(storedIn(vault.textOf(copy)).tasks.map(({ title }) => title)).toEqual([
        "本來的",
        "這裡加的",
      ]);
      expect(create.mock.calls.at(-1)?.[2]).toEqual({ conflictOf: TASKS });
      expect(vault.textOf(TASKS)).toBe(there);
      await expect.element(input()).not.toBeInTheDocument();
      expect(asksToConfirmLeaving()).toBe(false);
    },
  );

  test("a conflict copy of the same minute is not written over", async () => {
    const copy = ".kushi/tasks（Kushi 衝突 12-23 09.00）.json";
    const { vault, clock } = await openApp({ [TASKS]: tasksFileText([]), [copy]: "之前的" });
    await add("這裡加的");
    vault.changeBeforeNextWrite(TASKS, "壞了");
    clock.advance(1000);
    await expect
      .poll(() => vault.textOf(".kushi/tasks（Kushi 衝突 12-23 09.00 2）.json"))
      .toContain("這裡加的");
    expect(vault.textOf(copy)).toBe("之前的");
  });

  /** The app with a task added here and not written, over a file broken outside, where nothing can be written. */
  const brokenAndUnwritable = async () => {
    const opened = await openApp({ [TASKS]: tasksFileText([]) });
    await add("這裡加的");
    opened.vault.failWrites(true);
    opened.vault.writeOutside(TASKS, "壞了");
    comeBack();
    await expect.poll(problem).toMatch(/讀不懂/);
    opened.clock.advance(1000);
    await expect.element(page.getByText("任務的修改沒有存進去。")).toBeVisible();
    expect(asksToConfirmLeaving()).toBe(true);
    return opened;
  };

  test("into one that cannot be read, and no copy can be written: what was added waits until it is mended", async () => {
    const { vault } = await brokenAndUnwritable();
    vault.failWrites(false);
    vault.writeOutside(TASKS, tasksFileText([storedTask("別處加的")]));
    await userEvent.click(page.getByRole("button", { name: "再試一次" }).last());
    await expect.poll(() => storedTitles(vault)).toEqual(["別處加的", "這裡加的"]);
  });

  test("or can be let go of", async () => {
    const { vault } = await brokenAndUnwritable();
    await userEvent.click(page.getByRole("button", { name: "放棄修改" }));
    await expect.poll(asksToConfirmLeaving).toBe(false);
    expect(vault.textOf(TASKS)).toBe("壞了");
  });

  test("shows on coming back to Kushi, what is typed staying as it is", async () => {
    const { vault } = await openApp();
    await userEvent.click(input());
    await userEvent.keyboard("打到一半");
    vault.writeOutside(TASKS, tasksFileText([storedTask("別處加的")]));
    comeBack();
    await expect.poll(taskTitles).toEqual(["別處加的"]);
    await expect.element(input()).toHaveValue("打到一半");
    await expect.element(input()).toHaveFocus();
  });
});

test("a tasks file that cannot be read now is no empty one: it says so, and nothing can be added", async () => {
  const clock = createManualClock();
  const vault = createMemoryVault({
    name: "筆記庫",
    files: { [TASKS]: tasksFileText([storedTask("訂旅館")]) },
  });
  const working = vault.readNote;
  let failing = true;
  const failingVault: MemoryVault = {
    ...vault,
    readNote: async (path) => {
      if (!failing) return working(path);
      return err(new VaultAccessFailed("no access"));
    },
  };
  await renderApp("/tasks", fakeVaultSource({ start: { _tag: "Ready", vault: failingVault } }), {
    clock,
  });
  await expect.poll(problem).toMatch(/^沒辦法讀取任務。/);
  await expect.element(input()).not.toBeInTheDocument();
  failing = false;
  await userEvent.click(page.getByRole("button", { name: "再試一次" }));
  await expect.poll(taskTitles).toEqual(["訂旅館"]);
});

test("at a phone's width the page fits, long titles and all", async () => {
  await showOnPhone(320, 640);
  await openApp({
    [TASKS]: tasksFileText([
      storedTask("https://kushi.test/一個沒有空格的很長很長很長的網址".repeat(3), {
        day: "2026-12-21",
      }),
    ]),
  });
  await expect.poll(() => taskTitles().length).toBe(1);
  expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
  await add("手機加的");
  expect(taskTitles()).toContain("手機加的");
});
