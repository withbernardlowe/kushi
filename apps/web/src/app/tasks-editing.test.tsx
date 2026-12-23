import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { inChromium } from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  comeBack,
  emulateTouchScreen,
  renderApp,
  showOnPhone,
  textsOf,
  unmountApps,
} from "./testing.tsx";
import {
  storedFile,
  storedTask,
  type StoredTask,
  tasksFileText,
  taskGroups,
  finishedTasks,
  taskTitles,
} from "./tasks/testing.ts";
import { compose } from "./typing-testing.ts";

const TASKS = ".kushi/tasks.json";

beforeEach(() => localStorage.clear());
afterEach(() => {
  unmountApps();
  vi.restoreAllMocks();
});

/** Opens the task page with a vault that has `tasks`, the clock at 23 December 2026 09:00. */
const openTasks = async (...tasks: readonly StoredTask[]) => {
  const clock = createManualClock(new Date(2026, 11, 23, 9, 0));
  const vault = createMemoryVault({
    name: "筆記庫",
    files: { "想法.md": "# 想法\n", [TASKS]: tasksFileText(tasks) },
  });
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  const { router } = await renderApp("/tasks", source, { clock });
  await expect.poll(taskTitles).not.toEqual([]);
  return { vault, clock, router };
};

const plan = () => [
  storedTask("回覆確認信", { day: "2026-12-21" }),
  storedTask("列打包清單", { day: "2026-12-23" }),
  storedTask("確認燈光", { day: "2026-12-28" }),
];

const titleOf = (title: string) => page.getByRole("button", { name: `${title}，修改標題` });
/** The box a title is edited in. */
const box = () => page.getByRole("textbox", { name: "任務的標題" });
const input = () => page.getByRole("textbox", { name: "新增任務" });

/** Replaces what the focused box holds with `text`. */
const retype = (text: string) => userEvent.keyboard(`{ControlOrMeta>}a{/ControlOrMeta}${text}`);

/** What the changes of the task made as `title` set, in order, without the one that made it. */
const changesOf = (vault: MemoryVault, title: string) =>
  storedFile(vault)
    .tasks.find(({ changes }) => changes[0]?.set["title"] === title)
    ?.changes.slice(1)
    .map(({ set }) => set);

/** Has another device add a change to the task made as `title`, which this one then sees. */
const changeElsewhere = async (vault: MemoryVault, title: string, set: Record<string, unknown>) => {
  const tasks = storedFile(vault).tasks.map((task) =>
    task.changes[0]?.set["title"] === title
      ? {
          ...task,
          changes: [
            ...task.changes,
            { id: crypto.randomUUID(), at: new Date(2026, 11, 23, 8).toISOString(), set },
          ],
        }
      : task,
  );
  const reads = vi.spyOn(vault, "readNote");
  vault.writeOutside(TASKS, tasksFileText([...tasks, storedTask("別處加的")]));
  comeBack();
  await expect.poll(() => reads.mock.calls.length).toBeGreaterThan(0);
  await new Promise((resolve) => setTimeout(resolve, 50));
};

describe("editing a title", () => {
  test("a click on it edits it in place; Enter keeps it, as one change", async () => {
    const { vault, clock } = await openTasks(...plan());
    await userEvent.click(titleOf("列打包清單"));
    await expect.element(box()).toHaveFocus();
    await expect.element(box()).toHaveValue("列打包清單");
    await userEvent.keyboard("和行程{Enter}");
    await expect.element(box()).not.toBeInTheDocument();
    expect(taskTitles()).toEqual(["回覆確認信", "列打包清單和行程", "確認燈光"]);
    await expect.element(titleOf("列打包清單和行程")).toHaveFocus();
    clock.advance(1000);
    await expect
      .poll(() => changesOf(vault, "列打包清單"))
      .toEqual([{ title: "列打包清單和行程" }]);
  });

  test("leaving it keeps it too, without taking the focus back", async () => {
    const { vault, clock } = await openTasks(...plan());
    await userEvent.click(titleOf("列打包清單"));
    await retype("  列清單 ");
    await userEvent.click(input());
    expect(taskTitles()).toContain("列清單");
    await expect.element(input()).toHaveFocus();
    clock.advance(1000);
    await expect.poll(() => changesOf(vault, "列打包清單")).toEqual([{ title: "列清單" }]);
  });

  test("so does leaving the page while editing", async () => {
    const { vault, clock, router } = await openTasks(...plan());
    await userEvent.click(titleOf("列打包清單"));
    await retype("列清單");
    await router.navigate({ to: "/" });
    await expect.element(input()).not.toBeInTheDocument();
    clock.advance(1000);
    await expect.poll(() => changesOf(vault, "列打包清單")).toEqual([{ title: "列清單" }]);
  });

  test.each([
    ["Esc", "別的{Escape}"],
    ["Enter with nothing different", "列打包清單{Enter}"],
    ["Enter with it blank", "  {Enter}"],
  ])("%s leaves it as it was, and records nothing", async (_, keys) => {
    const { vault, clock } = await openTasks(...plan());
    await userEvent.click(titleOf("列打包清單"));
    await retype(keys);
    await expect.element(titleOf("列打包清單")).toHaveFocus();
    await expect.element(box()).not.toBeInTheDocument();
    clock.advance(1000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(changesOf(vault, "列打包清單")).toEqual([]);
  });

  test("by keyboard alone: Tab goes to it from its box, Enter edits it", async () => {
    await openTasks(...plan());
    page.getByRole("checkbox", { name: "回覆確認信" }).element().focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(titleOf("回覆確認信")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(box()).toHaveFocus();
    await expect.element(box()).toHaveValue("回覆確認信");
  });

  test("a finished task's title can be edited as well", async () => {
    await openTasks(...plan(), storedTask("寄草稿", { status: "done" }));
    await userEvent.click(page.getByRole("button", { name: "已完成" }));
    await userEvent.click(titleOf("寄草稿"));
    await retype("寄定稿{Enter}");
    await expect.element(titleOf("寄定稿")).toHaveFocus();
  });

  test("a long title is edited over all its lines, its row as tall as before; pasted lines become one", async () => {
    const long = "把每一張舊照片都看過一次再決定要留哪幾張".repeat(5);
    await openTasks(storedTask(long));
    const height = () => document.querySelector(".task-row")?.getBoundingClientRect().height;
    const before = height();
    await userEvent.click(titleOf(long));
    await expect.element(box()).toHaveFocus();
    expect(height()).toBe(before);
    await userEvent.fill(box(), "第一行\n第二行");
    await userEvent.keyboard("{Enter}");
    expect(taskTitles()).toEqual(["第一行 第二行"]);
  });

  describe("with an IME", () => {
    test.each([
      ["isComposing", { isComposing: true }],
      // Safari sends the composition's last keydown as keyCode 229 after compositionend.
      ["keyCode 229", { keyCode: 229 }],
    ])("its Enter and Esc (%s) neither keep nor give up the title", async (_, composing) => {
      const { vault } = await openTasks(...plan());
      await userEvent.click(titleOf("列打包清單"));
      await retype("列清單");
      for (const key of ["Enter", "Escape"]) {
        box()
          .element()
          .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...composing }));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      await expect.element(box()).toHaveValue("列清單");
      await expect.element(box()).toHaveFocus();
      expect(changesOf(vault, "列打包清單")).toEqual([]);
      await userEvent.keyboard("{Enter}");
      expect(taskTitles()).toContain("列清單");
    });

    // A composition over CDP (docs/agents/editor-input.md): only Chromium.
    test.runIf(inChromium)("Enter and Esc while composing are the IME's", async () => {
      await openTasks(...plan());
      await userEvent.click(titleOf("列打包清單"));
      await retype("訂");
      await compose("ㄌㄩˇ");
      for (const code of ["Enter", "Escape"]) {
        await cdp().send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Process",
          code,
          windowsVirtualKeyCode: 229,
          nativeVirtualKeyCode: 229,
        });
      }
      await expect.element(box()).toHaveValue("訂ㄌㄩˇ");
      await cdp().send("Input.insertText", { text: "旅館" });
      await expect.element(box()).toHaveValue("訂旅館");
      await userEvent.keyboard("{Enter}");
      expect(taskTitles()).toContain("訂旅館");
    });
  });

  describe("while another device's change comes in", () => {
    test.each([
      ["another day", { day: "2026-12-30" }],
      ["done", { status: "done" }],
      ["deleted", { deleted: true }],
    ])("(%s) what is typed stays, and is kept with it", async (_, set) => {
      const { vault, clock } = await openTasks(...plan());
      await userEvent.click(titleOf("列打包清單"));
      await retype("列清");
      const element = box().element();
      await changeElsewhere(vault, "列打包清單", set);
      expect(document.activeElement).toBe(element);
      await userEvent.keyboard("單{Enter}");
      await expect.poll(taskTitles).toContain("別處加的");
      clock.advance(1000);
      await expect.poll(() => changesOf(vault, "列打包清單")).toEqual([set, { title: "列清單" }]);
    });

    test("midnight does not take the box away either", async () => {
      const { clock } = await openTasks(storedTask("挑題目", { day: "2026-12-24" }));
      await userEvent.click(titleOf("挑題目"));
      await retype("挑選題");
      clock.advance(16 * 3600_000);
      await expect.element(box()).toHaveValue("挑選題");
      await userEvent.keyboard("目{Enter}");
      expect(taskGroups()).toEqual([["今天", "1", [["挑選題目", "今天"]]]]);
    });

    test.runIf(inChromium)("a composition goes on too", async () => {
      const { vault } = await openTasks(...plan());
      await userEvent.click(titleOf("列打包清單"));
      await retype("訂");
      await compose("ㄌㄩˇ");
      await changeElsewhere(vault, "列打包清單", { day: "2026-12-30" });
      await cdp().send("Input.insertText", { text: "旅館" });
      await expect.element(box()).toHaveValue("訂旅館");
    });

    test("a title changed there is not put back by leaving this one as it was", async () => {
      const { vault, clock } = await openTasks(...plan());
      await userEvent.click(titleOf("列打包清單"));
      await changeElsewhere(vault, "列打包清單", { title: "別處改的" });
      await expect.element(box()).toHaveValue("列打包清單");
      await userEvent.keyboard("{Enter}");
      await expect.element(titleOf("別處改的")).toHaveFocus();
      clock.advance(1000);
      expect(changesOf(vault, "列打包清單")).toEqual([{ title: "別處改的" }]);
    });

    test("a file that can no longer be changed leaves what is typed in its box", async () => {
      const { vault } = await openTasks(...plan());
      await userEvent.click(titleOf("列打包清單"));
      await retype("列清單");
      vault.writeOutside(TASKS, JSON.stringify({ version: 2, tasks: [] }));
      comeBack();
      await expect.element(page.getByRole("alert")).toBeVisible();
      await userEvent.keyboard("{Enter}");
      await expect.element(box()).toHaveValue("列清單");
      await userEvent.keyboard("{Escape}");
      await expect.element(box()).not.toBeInTheDocument();
    });
  });
});

describe("deleting a task", () => {
  const rowOf = (title: string) => page.getByRole("listitem").filter({ hasText: title });
  const moreOf = (title: string) => rowOf(title).getByRole("button", { name: "這個任務的選單" });
  const checkOf = (title: string) => page.getByRole("checkbox", { name: title });
  const undo = () => page.getByRole("button", { name: "復原" });
  const notices = () => textsOf(".notice-text");

  const remove = async (title: string) => {
    await userEvent.hover(rowOf(title));
    await userEvent.click(moreOf(title));
    await userEvent.click(page.getByRole("menuitem", { name: "刪除" }));
  };

  const removeByKey = async (title: string) => {
    moreOf(title).element().focus();
    await userEvent.keyboard("{Enter}");
    // The menu is open, and has the focus, only a moment later.
    await expect.element(page.getByRole("menuitem", { name: "標成已取消" })).toHaveFocus();
    await userEvent.keyboard("{End}{Enter}");
  };

  test("⋯ has 刪除 last, apart, which asks nothing: the task is gone from the page and stays in the file", async () => {
    const { vault, clock } = await openTasks(...plan());
    await userEvent.hover(rowOf("列打包清單"));
    await userEvent.click(moreOf("列打包清單"));
    expect(
      Array.from(document.querySelectorAll(".menu:popover-open [role=menu] > *"), (item) =>
        item.matches("hr") ? "—" : item.textContent,
      ),
    ).toEqual(["標成已取消", "—", "刪除"]);
    await userEvent.click(page.getByRole("menuitem", { name: "刪除" }));
    expect(taskTitles()).toEqual(["回覆確認信", "確認燈光"]);
    expect(taskGroups()[0]?.[1]).toBe("1");
    expect(notices()).toEqual(["已刪除「列打包清單」"]);
    clock.advance(1000);
    await expect.poll(() => changesOf(vault, "列打包清單")).toEqual([{ deleted: true }]);
  });

  test("復原 puts it back as it was, as one more change, and its notice goes", async () => {
    const { vault, clock } = await openTasks(...plan());
    const before = taskGroups();
    await remove("列打包清單");
    await userEvent.click(undo());
    expect(taskGroups()).toEqual(before);
    expect(notices()).toEqual([]);
    clock.advance(1000);
    await expect
      .poll(() => changesOf(vault, "列打包清單"))
      .toEqual([{ deleted: true }, { deleted: false }]);
    expect(storedFile(vault).tasks[1]).toMatchObject({
      title: "列打包清單",
      day: "2026-12-23",
      status: "open",
    });
  });

  test("a finished one goes back where it was: in place, or in 已完成", async () => {
    await openTasks(...plan(), storedTask("借攝影棚", { status: "cancelled" }));
    await userEvent.click(checkOf("列打包清單"));
    await remove("列打包清單");
    await userEvent.click(undo());
    expect(taskTitles()).toEqual(["回覆確認信", "列打包清單", "確認燈光"]);
    await expect.element(checkOf("列打包清單")).toBeChecked();

    await userEvent.click(page.getByRole("button", { name: "已完成" }));
    const finished = finishedTasks();
    await remove("借攝影棚");
    expect(finishedTasks()).toEqual([]);
    await userEvent.click(undo());
    expect(finishedTasks()).toEqual(finished);
  });

  test("復原 still works after another deletion, each on its own, and after leaving the page", async () => {
    const { vault, clock, router } = await openTasks(...plan());
    await remove("列打包清單");
    await remove("確認燈光");
    expect(notices()).toEqual(["已刪除「列打包清單」", "已刪除「確認燈光」"]);
    await userEvent.click(document.querySelector(".note-list-row") ?? panic("no note in the list"));
    await expect.element(input()).not.toBeInTheDocument();
    await userEvent.click(undo().first());
    expect(notices()).toEqual(["已刪除「確認燈光」"]);
    await router.navigate({ to: "/tasks" });
    await expect.poll(taskTitles).toEqual(["回覆確認信", "列打包清單"]);
    await userEvent.click(undo());
    expect(taskTitles()).toEqual(["回覆確認信", "列打包清單", "確認燈光"]);
    clock.advance(1000);
    await expect
      .poll(() => changesOf(vault, "確認燈光"))
      .toEqual([{ deleted: true }, { deleted: false }]);
  });

  test("shows although something was typed on the page just before", async () => {
    await openTasks(...plan());
    await userEvent.click(titleOf("列打包清單"));
    await retype("列清單{Enter}");
    await removeByKey("列清單");
    await expect.element(undo()).toBeVisible();
  });

  test("by keyboard alone: the focus goes to the next task, Tab reaches 復原, and the focus goes back to the task", async () => {
    await openTasks(...plan());
    await removeByKey("列打包清單");
    await expect.element(checkOf("確認燈光")).toHaveFocus();
    await userEvent.keyboard("{Tab}{Tab}{Tab}{Tab}");
    await expect.element(undo()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(checkOf("列打包清單")).toHaveFocus();
  });

  test("the last on the page gone, the focus goes to the one before; none left, to the page's heading", async () => {
    await openTasks(storedTask("買票"), storedTask("訂旅館"));
    await remove("買票");
    await expect.element(checkOf("訂旅館")).toHaveFocus();
    await remove("訂旅館");
    await expect.element(page.getByRole("heading", { name: "任務" })).toHaveFocus();
  });

  test("one that cannot be put back now, the file being newer, says so and can be tried again", async () => {
    const { vault } = await openTasks(...plan());
    await remove("列打包清單");
    vault.writeOutside(TASKS, JSON.stringify({ version: 2, tasks: [] }));
    comeBack();
    await expect.element(page.getByRole("alert")).toBeVisible();
    await userEvent.click(undo());
    await expect.poll(notices).toEqual(["「列打包清單」沒有復原，任務現在不能修改。"]);
  });

  test.runIf(inChromium)("on a phone: from the bottom sheet, and 復原 is 44px to tap", async () => {
    await showOnPhone();
    await emulateTouchScreen();
    await openTasks(...plan());
    await userEvent.click(moreOf("列打包清單"));
    await userEvent.click(page.getByRole("menuitem", { name: "刪除" }));
    await expect.element(undo()).toBeVisible();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(undo().element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(titleOf("確認燈光").element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    await userEvent.click(undo());
    expect(taskTitles()).toEqual(["回覆確認信", "列打包清單", "確認燈光"]);
  });
});
