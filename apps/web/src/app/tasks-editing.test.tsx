import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { inChromium } from "../editor/view/testing.ts";
import { comeBack, renderApp, unmountApps } from "./testing.tsx";
import {
  storedFile,
  storedTask,
  type StoredTask,
  tasksFileText,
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
    await userEvent.click(input());
    await userEvent.keyboard("{Tab}{Tab}");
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
