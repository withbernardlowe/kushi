import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { inChromium } from "../editor/view/testing.ts";
import {
  addressOf,
  canBeTapped,
  comeBack,
  emulateTouchScreen,
  renderApp,
  showOnPhone,
  textsOf,
  unmountApps,
} from "./testing.tsx";
import { storedFile, storedTask, taskGroups, tasksFileText } from "./tasks/testing.ts";

const TASKS = ".kushi/tasks.json";

beforeEach(() => localStorage.clear());
afterEach(() => {
  unmountApps();
  vi.restoreAllMocks();
});

/** Opens the task page with these tasks, at 09:00 on Wednesday 23 December 2026 unless told otherwise. */
const openTasks = async (
  tasks: readonly ReturnType<typeof storedTask>[] = [],
  now = new Date(2026, 11, 23, 9, 0),
) => {
  const clock = createManualClock(now);
  const files = { "想法.md": "# 想法\n", [TASKS]: tasksFileText(tasks) };
  const vault = createMemoryVault({ name: "筆記庫", files });
  const { router } = await renderApp(
    "/tasks",
    fakeVaultSource({ start: { _tag: "Ready", vault } }),
    { clock },
  );
  await expect.element(input()).toBeVisible();
  return { vault, clock, router };
};

const input = () => page.getByRole("textbox", { name: "新增任務" });
const inputDate = () => page.getByRole("button", { name: /^(排日期$|日期：)/ });
/** The date of the task `title` on the page. */
const dateOf = (title: string) =>
  page.getByRole("button", { name: `「${title}」的日期`, exact: false });
const item = (name: string) => page.getByRole("menuitem", { name, exact: false });
const field = () => page.getByLabelText("日期", { exact: true });

/** Opens the menu of the date focused, by keyboard, and goes `down` from its first item. */
const openByKeyboard = async (down = 0) => {
  await userEvent.keyboard("{Enter}");
  await expect.element(item("今天")).toHaveFocus();
  if (down > 0) await userEvent.keyboard("{ArrowDown}".repeat(down));
};

const choose = async (date: ReturnType<typeof dateOf>, name: string) => {
  await userEvent.click(date);
  await userEvent.click(item(name));
};

/** Every group's name and its rows, without the number. */
const rows = () => taskGroups().map(([name, , tasks]) => [name, tasks]);

const changesOf = (vault: MemoryVault) =>
  (storedFile(vault).tasks[0] ?? panic("no task")).changes.map(({ set }) => set);

describe("the date of a task", () => {
  test("opens a menu of days, each with its date", async () => {
    await openTasks([storedTask("確認燈光", { day: "2026-12-28" })]);
    await userEvent.click(dateOf("確認燈光"));
    await expect.element(item("今天")).toBeVisible();
    expect(textsOf(".day-menu [role=menuitem]")).toEqual([
      "今天 12/23",
      "明天 12/24",
      "下週一 12/28",
      "選日期…",
      "不排日期",
    ]);
  });

  test.each([
    ["今天", ["今天", [["訂旅館", "今天"]]]],
    ["明天", ["之後", [["訂旅館", "明天"]]]],
    ["下週一", ["之後", [["訂旅館", "12/28 週一"]]]],
    ["不排日期", ["沒排日期", [["訂旅館", "排日期"]]]],
  ])("%s moves it to its group at once", async (name, group) => {
    await openTasks([storedTask("訂旅館", { day: "2026-12-21" })]);
    expect(rows()).toEqual([["今天", [["訂旅館", "12/21 過期"]]]]);
    await choose(dateOf("訂旅館"), name);
    await expect.poll(rows).toEqual([group]);
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  });

  test("a task on no day can be given one", async () => {
    await openTasks([storedTask("找露營地點")]);
    expect(rows()).toEqual([["沒排日期", [["找露營地點", "排日期"]]]]);
    await choose(dateOf("找露營地點"), "今天");
    await expect.poll(rows).toEqual([["今天", [["找露營地點", "今天"]]]]);
  });

  test("each move is one more change in the file, the days before still there", async () => {
    const { vault, clock } = await openTasks([storedTask("訂旅館", { day: "2026-12-21" })]);
    await choose(dateOf("訂旅館"), "明天");
    await choose(dateOf("訂旅館"), "下週一");
    await choose(dateOf("訂旅館"), "下週一");
    await choose(dateOf("訂旅館"), "不排日期");
    clock.advance(1000);
    await expect
      .poll(() => changesOf(vault))
      .toEqual([
        { title: "訂旅館", status: "open", day: "2026-12-21" },
        { day: "2026-12-24" },
        { day: "2026-12-28" },
        { day: null },
      ]);
    expect(storedFile(vault).tasks[0]?.day).toBeNull();
  });

  test("a finished task's date is only text", async () => {
    await openTasks([storedTask("看得到的"), storedTask("寄草稿", { status: "done" })]);
    await expect.element(dateOf("看得到的")).toBeVisible();
    await expect.element(dateOf("寄草稿")).not.toBeInTheDocument();
  });

  test("so is one in a file Kushi must not change", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: {
        [TASKS]: JSON.stringify({
          version: 2,
          tasks: [storedTask("訂旅館", { day: "2026-12-21" })],
        }),
      },
    });
    await renderApp("/tasks", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
      clock: createManualClock(new Date(2026, 11, 23, 9, 0)),
    });
    await expect.poll(rows).toEqual([["今天", [["訂旅館", "12/21 過期"]]]]);
    await expect.element(dateOf("訂旅館")).not.toBeInTheDocument();
  });
});

describe("the menu by keyboard", () => {
  test("Enter opens it onto its first item, the arrows go through it, Esc gives the focus back", async () => {
    await openTasks([storedTask("訂旅館", { day: "2026-12-21" })]);
    dateOf("訂旅館").element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("今天")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.element(item("下週一")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await expect.element(dateOf("訂旅館")).toHaveFocus();
    expect(rows()).toEqual([["今天", [["訂旅館", "12/21 過期"]]]]);
  });

  test("once a day is chosen, the focus is on the date where the task went", async () => {
    await openTasks([storedTask("訂旅館", { day: "2026-12-21" }), storedTask("找露營地點")]);
    dateOf("訂旅館").element().focus();
    await openByKeyboard();
    await userEvent.keyboard("{End}{Enter}");
    await expect.poll(() => rows().map(([name]) => name)).toEqual(["沒排日期"]);
    await expect.element(dateOf("訂旅館")).toHaveFocus();
    // And Tab still gets there.
    await userEvent.keyboard("{Tab}{Shift>}{Tab}{/Shift}");
    await expect.element(dateOf("訂旅館")).toHaveFocus();
    await openByKeyboard(1);
    await userEvent.keyboard("{Enter}");
    await expect.poll(rows).toContainEqual(["之後", [["訂旅館", "明天"]]]);
    // In the same group, too.
    await openByKeyboard(2);
    await userEvent.keyboard("{Enter}");
    await expect.poll(rows).toContainEqual(["之後", [["訂旅館", "12/28 週一"]]]);
    await expect.element(dateOf("訂旅館")).toHaveFocus();
  });

  test("選日期… is a field to type a day in, which goes with Enter and not before", async () => {
    await openTasks([storedTask("訂旅館", { day: "2026-12-21" })]);
    dateOf("訂旅館").element().focus();
    await openByKeyboard(3);
    await userEvent.keyboard("{Enter}");
    await expect.element(field()).toHaveFocus();
    // Today, not the day gone by: that one cannot be chosen again.
    await expect.element(field()).toHaveValue("2026-12-23");
    // Which part of the date comes first is the browser's language's: a key, then the whole of it.
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.fill(field(), "2026-12-30");
    expect(rows()).toEqual([["今天", [["訂旅館", "12/21 過期"]]]]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(rows).toEqual([["之後", [["訂旅館", "12/30 週三"]]]]);
    await expect.element(dateOf("訂旅館")).toHaveFocus();
  });

  test("Esc in the field closes it, the focus back on the date, and it opens on the menu again", async () => {
    await openTasks([storedTask("訂旅館", { day: "2026-12-28" })]);
    dateOf("訂旅館").element().focus();
    await openByKeyboard(3);
    await userEvent.keyboard("{Enter}");
    await expect.element(field()).toHaveValue("2026-12-28");
    await userEvent.keyboard("{Escape}");
    await expect.element(dateOf("訂旅館")).toHaveFocus();
    await expect.element(field()).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect.element(item("今天")).toHaveFocus();
  });
});

describe("選日期… with a mouse", () => {
  test("opens the browser's calendar, and a day picked in it goes at once", async () => {
    const calendar = vi.spyOn(HTMLInputElement.prototype, "showPicker").mockReturnValue();
    await openTasks([storedTask("訂旅館")]);
    await choose(dateOf("訂旅館"), "選日期…");
    await expect.element(field()).toHaveFocus();
    expect(calendar).toHaveBeenCalled();
    // As the calendar does it: the value, with no key pressed.
    await userEvent.fill(field(), "2027-01-05");
    await expect.poll(rows).toEqual([["之後", [["訂旅館", "1/5 週二"]]]]);
    await expect.element(field()).not.toBeInTheDocument();
  });

  test("a day gone by is not taken", async () => {
    vi.spyOn(HTMLInputElement.prototype, "showPicker").mockReturnValue();
    await openTasks([storedTask("訂旅館")]);
    await choose(dateOf("訂旅館"), "選日期…");
    await userEvent.fill(field(), "2026-12-22");
    await userEvent.click(page.getByRole("button", { name: "排到這天" }));
    await expect.element(field()).toBeVisible();
    expect(rows()).toEqual([["沒排日期", [["訂旅館", "排日期"]]]]);
  });
});

describe("a day chosen before adding", () => {
  test("goes with the task, and is then cleared", async () => {
    const { vault, clock } = await openTasks();
    await userEvent.click(input());
    await userEvent.keyboard("訂旅館");
    await choose(inputDate(), "明天");
    await expect.element(inputDate()).toHaveTextContent("明天");
    // Back where the title is typed: Enter adds it.
    await expect.element(input()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(rows()).toEqual([["之後", [["訂旅館", "明天"]]]]);
    await expect.element(inputDate()).toHaveTextContent("排日期");
    await userEvent.keyboard("買票{Enter}");
    expect(rows()).toContainEqual(["沒排日期", [["買票", "排日期"]]]);
    clock.advance(1000);
    await expect
      .poll(() => storedFile(vault).tasks.map(({ day }) => day))
      .toEqual(["2026-12-24", null]);
  });

  test("不排日期 takes it back, and a blank title leaves it", async () => {
    await openTasks();
    await choose(inputDate(), "今天");
    await expect.element(input()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(inputDate()).toHaveTextContent("今天");
    await choose(inputDate(), "不排日期");
    await expect.element(inputDate()).toHaveTextContent("排日期");
  });
});

describe("past midnight", () => {
  const tasks = () => [
    storedTask("今天的", { day: "2026-12-23" }),
    storedTask("明天的", { day: "2026-12-24" }),
  ];

  test("the groups change by themselves, day after day", async () => {
    const { clock } = await openTasks(tasks(), new Date(2026, 11, 23, 23, 59));
    expect(rows()).toEqual([
      ["今天", [["今天的", "今天"]]],
      ["之後", [["明天的", "明天"]]],
    ]);
    clock.advance(59_999);
    expect(rows()).toHaveLength(2);
    clock.advance(1);
    await expect.poll(rows).toEqual([
      [
        "今天",
        [
          ["今天的", "12/23 過期"],
          ["明天的", "今天"],
        ],
      ],
    ]);
    clock.advance(24 * 3_600_000);
    await expect
      .poll(() => rows()[0]?.[1])
      .toEqual([
        ["今天的", "12/23 過期"],
        ["明天的", "12/24 過期"],
      ]);
  });

  test("they do on coming back, when the timer did not run in the background", async () => {
    let now = new Date(2026, 11, 23, 23, 0);
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { [TASKS]: tasksFileText(tasks()) },
    });
    await renderApp("/tasks", fakeVaultSource({ start: { _tag: "Ready", vault } }), {
      clock: { now: () => now, after: () => () => undefined },
    });
    await expect.poll(rows).toHaveLength(2);
    now = new Date(2026, 11, 24, 8, 0);
    comeBack();
    await expect.poll(rows).toEqual([
      [
        "今天",
        [
          ["今天的", "12/23 過期"],
          ["明天的", "今天"],
        ],
      ],
    ]);
  });

  test("a task is never moved by that: the file stays as it is", async () => {
    const { vault, clock } = await openTasks(tasks(), new Date(2026, 11, 23, 23, 59));
    const before = vault.textOf(TASKS);
    clock.advance(24 * 3_600_000);
    await expect.poll(() => rows()[0]?.[1]).toHaveLength(2);
    expect(vault.textOf(TASKS)).toBe(before);
  });
});

describe("on a phone", () => {
  test("the days are in a sheet, and choosing one moves the task", async () => {
    await showOnPhone();
    const { router } = await openTasks([storedTask("訂旅館", { day: "2026-12-21" })]);
    await userEvent.click(dateOf("訂旅館"));
    await expect.element(page.getByRole("dialog", { name: "「訂旅館」的日期" })).toBeVisible();
    await userEvent.click(item("明天"));
    await expect.poll(rows).toEqual([["之後", [["訂旅館", "明天"]]]]);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(dateOf("訂旅館")).toHaveFocus();
    expect(addressOf(router)).toBe("/tasks");
  });

  test("so is the field, whose button takes the day", async () => {
    vi.spyOn(HTMLInputElement.prototype, "showPicker").mockReturnValue();
    await showOnPhone(320, 640);
    await openTasks([storedTask("訂旅館")]);
    await choose(dateOf("訂旅館"), "選日期…");
    await expect.element(field()).toBeVisible();
    expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
    await userEvent.click(page.getByRole("button", { name: "排到這天" }));
    await expect.poll(rows).toEqual([["今天", [["訂旅館", "今天"]]]]);
  });

  test.runIf(inChromium)(
    "what a finger taps is at least 44px, and a day waits for the button",
    async () => {
      vi.spyOn(HTMLInputElement.prototype, "showPicker").mockReturnValue();
      await showOnPhone();
      await emulateTouchScreen();
      await openTasks([storedTask("訂旅館")]);
      const big = (element: Element) => {
        const { width, height } = element.getBoundingClientRect();
        expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
        expect(canBeTapped(element)).toBe(true);
      };
      big(inputDate().element());
      big(dateOf("訂旅館").element());
      await choose(dateOf("訂旅館"), "選日期…");
      big(field().element());
      big(page.getByRole("button", { name: "排到這天" }).element());
      // An iPhone's wheels change the day at every turn.
      await userEvent.fill(field(), "2026-12-30");
      expect(rows()).toEqual([["沒排日期", [["訂旅館", "排日期"]]]]);
      await userEvent.click(page.getByRole("button", { name: "排到這天" }));
      await expect.poll(rows).toEqual([["之後", [["訂旅館", "12/30 週三"]]]]);
    },
  );
});
