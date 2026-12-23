import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { inChromium, mouse } from "../editor/view/testing.ts";
import {
  addressOf,
  canBeTapped,
  comeBack,
  emulateTouchScreen,
  renderApp,
  showKeyboard,
  showOnComputer,
  showOnPhone,
  showSafeAreas,
  textsOf,
  touchDrag,
  unmountApps,
} from "./testing.tsx";
import {
  finishedTasks,
  storedFile,
  storedTask,
  type StoredTask,
  taskGroups,
  tasksFileText,
  taskTitles,
} from "./tasks/testing.ts";
import { compose, frame } from "./typing-testing.ts";

const TASKS = ".kushi/tasks.json";
const NEWER = JSON.stringify({ version: 2, tasks: [storedTask("訂旅館")] });

beforeEach(async () => {
  localStorage.clear();
  await showOnPhone();
});
afterEach(() => {
  unmountApps();
  vi.restoreAllMocks();
});

/** Opens the app at `path`, at 09:00 on Wednesday 23 December 2026. */
const openApp = async (tasks: readonly StoredTask[] | string, path = "/tasks", notes = 1) => {
  const clock = createManualClock(new Date(2026, 11, 23, 9, 0));
  const vault = createMemoryVault({
    name: "筆記庫",
    files: {
      ...Object.fromEntries(
        Array.from({ length: notes }, (_, index) => [`筆記${index + 1}號.md`, "# 想法\n"]),
      ),
      [TASKS]: typeof tasks === "string" ? tasks : tasksFileText(tasks),
    },
  });
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  const { router } = await renderApp(path, source, { clock });
  if (path === "/tasks") await expect.element(plus()).toBeVisible();
  return { vault, clock, router };
};

const plan = () => [
  storedTask("回覆確認信", { day: "2026-12-21" }),
  storedTask("列打包清單", { day: "2026-12-23" }),
  storedTask("確認燈光", { day: "2026-12-28" }),
];

const plus = () => page.getByRole("button", { name: "新增任務", exact: true });
const addSheet = () => page.getByRole("dialog", { name: "新增任務" });
const addBox = () => addSheet().getByRole("textbox", { name: "新增任務" });
const addButton = () => addSheet().getByRole("button", { name: "新增", exact: true });
const editSheet = () => page.getByRole("dialog", { name: "編輯任務" });
const titleBox = () => page.getByRole("textbox", { name: "任務的標題" });
const inSheet = (name: string) => editSheet().getByRole("button", { name, exact: true });
const menuItem = (name: string) => editSheet().getByRole("menuitem", { name });
const rowOf = (title: string) => page.getByRole("listitem").filter({ hasText: title });
/** What opens the task `title`: its title, with its day under it. */
const taskOf = (title: string) => rowOf(title).getByRole("button");
const checkOf = (title: string) => page.getByRole("checkbox", { name: title });
/** Why tasks cannot be changed, as the open sheet says it. */
const whySheet = () => document.querySelector("dialog[open] [role=alert]")?.textContent ?? "";
const undo = () => page.getByRole("button", { name: "復原" });
const boxOf = (target: { element: () => Element }) => target.element().getBoundingClientRect();

const rows = () => taskGroups().map(([name, , tasks]) => [name, tasks]);
const stored = (vault: MemoryVault) =>
  storedFile(vault).tasks.map(({ title, day }) => [title, day]);
const changesOf = (vault: MemoryVault, index: number) =>
  storedFile(vault)
    .tasks[index]?.changes.slice(1)
    .map(({ set }) => set);

const openAdd = async (text = "") => {
  await userEvent.click(plus());
  await expect.element(addBox()).toHaveFocus();
  if (text !== "") await userEvent.keyboard(text);
};
const openEdit = async (title: string) => {
  await userEvent.click(taskOf(title));
  await expect.element(editSheet()).toBeVisible();
};
/** Puts the caret at the end of the title in the sheet, and types. */
const typeTitle = async (text: string) => {
  await userEvent.click(titleBox());
  await userEvent.keyboard(`{End}${text}`);
};

const noSidewaysScroll = () => expect(document.documentElement.scrollWidth).toBe(window.innerWidth);

/** Each way a sheet is closed without choosing anything in it. */
const WAYS_OUT = ["a drag down", "a tap outside", "the system's back"] as const;
const leave = async (
  how: (typeof WAYS_OUT)[number],
  router: Awaited<ReturnType<typeof openApp>>["router"],
) => {
  const { top } = boxOf(page.getByRole("dialog"));
  if (how === "the system's back") router.history.back();
  if (how === "a tap outside") await mouse.click(200, top - 40);
  if (how === "a drag down") {
    await mouse.move(200, top + 10);
    await mouse.down(200, top + 10);
    await mouse.move(200, top + 80);
    await mouse.move(200, top + 260);
    await mouse.up(200, top + 260);
  }
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
};

describe("getting to the task page", () => {
  const entry = () => page.getByRole("banner").getByRole("link", { name: "任務" });
  const scroller = () =>
    document.querySelector('nav[aria-label="筆記清單"]')?.parentElement ?? panic("no list");

  test.each(["‹", "the system's back"])(
    "the icon over the list opens it; %s goes back to the list where it was",
    async (how) => {
      const { router } = await openApp(plan(), "/", 60);
      await expect.element(entry()).toBeVisible();
      scroller().scrollTop = 600;
      await userEvent.click(entry());
      await expect.poll(() => addressOf(router)).toBe("/tasks");
      await expect.element(page.getByRole("heading", { name: "任務" })).toHaveFocus();
      expect(page.getByRole("banner").element().textContent).toContain("任務");
      if (how === "‹") await userEvent.click(page.getByRole("button", { name: "回到清單" }));
      else router.history.back();
      await expect.poll(() => addressOf(router)).toBe("/");
      await expect.element(entry()).toBeVisible();
      expect(scroller().scrollTop).toBe(600);
    },
  );

  test("＋ on the list still makes a note", async () => {
    const { router } = await openApp([], "/");
    await expect.element(plus()).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "新增筆記", exact: true }));
    await expect.poll(() => addressOf(router)).toBe("/n/未命名.md");
  });
});

describe("adding a task", () => {
  test("＋ has a sheet with the box, the days and 新增, which saves it at once", async () => {
    const { vault } = await openApp([]);
    await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
    await openAdd("訂旅館");
    await userEvent.click(addSheet().getByRole("button", { name: "明天" }));
    await expect.element(addBox()).toHaveFocus();
    await userEvent.click(addButton());
    await expect.element(addSheet()).not.toBeInTheDocument();
    await expect.element(plus()).toHaveFocus();
    expect(rows()).toEqual([["之後", [["訂旅館", "明天"]]]]);
    await expect.poll(() => stored(vault)).toEqual([["訂旅館", "2026-12-24"]]);
    await openAdd();
    await expect.element(addBox()).toHaveValue("");
    await userEvent.keyboard("買票{Enter}");
    await expect.element(addSheet()).not.toBeInTheDocument();
    expect(taskTitles()).toEqual(["訂旅館", "買票"]);
  });

  test("a blank title adds nothing, and the sheet stays", async () => {
    await openApp([]);
    await openAdd("  {Enter}");
    await userEvent.click(addButton());
    await expect.element(addSheet()).toBeVisible();
    await expect.element(addBox()).toHaveFocus();
    expect(taskTitles()).toEqual([]);
  });

  test("選日期… has the date field in the sheet, and then says the day; a tap lets go of it", async () => {
    vi.spyOn(HTMLInputElement.prototype, "showPicker").mockReturnValue();
    await openApp([]);
    await openAdd("訂旅館");
    await userEvent.click(addSheet().getByRole("button", { name: "選日期…" }));
    await userEvent.fill(page.getByLabelText("日期", { exact: true }), "2026-12-30");
    const button = addSheet().getByRole("button", { name: "排到這天" });
    // With a mouse, the day picked in the calendar goes at once.
    if (button.query() !== null) await userEvent.click(button);
    const chosen = addSheet().getByRole("button", { name: "12/30 週三" });
    await expect.element(chosen).toHaveAttribute("aria-pressed", "true");
    await expect.element(addBox()).toHaveFocus();
    await userEvent.click(chosen);
    await expect.element(addSheet().getByRole("button", { name: "選日期…" })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.poll(rows).toEqual([["沒排日期", [["訂旅館", ""]]]]);
  });

  test.each(WAYS_OUT)(
    "%s closes it and adds nothing; what was typed is there again",
    async (how) => {
      const { router } = await openApp(plan());
      await openAdd("訂旅館");
      await leave(how, router);
      expect(addressOf(router)).toBe("/tasks");
      expect(taskTitles()).toHaveLength(3);
      await openAdd();
      await expect.element(addBox()).toHaveValue("訂旅館");
    },
  );

  test.each([
    ["only what can be seen gets smaller", 508, 0],
    ["and is moved down, as iPhone does", 420, 60],
  ])("with the keyboard up (%s), all of it can be tapped", async (_, height, top) => {
    await openApp(plan());
    showSafeAreas({ top: 47, bottom: 34 });
    await openAdd("訂旅館");
    await showKeyboard(height, top);
    for (const target of [addBox(), ...addSheet().getByRole("button").all()]) {
      expect(canBeTapped(target.element())).toBe(true);
    }
    expect(boxOf(addSheet()).bottom).toBe(top + height);
  });

  test("＋ is not over the page while the keyboard is up", async () => {
    await openApp(plan());
    await openAdd("訂旅館");
    const shown = () =>
      document
        .querySelector(".task-page > .add-button")
        ?.checkVisibility({ visibilityProperty: true });
    expect(shown()).toBe(true);
    await showKeyboard(508);
    expect(shown()).toBe(false);
  });

  test("so it can in a small phone's window made smaller itself", async () => {
    await showOnPhone(320, 300);
    await openApp(plan());
    await openAdd("訂旅館");
    for (const target of [addBox(), ...addSheet().getByRole("button").all()]) {
      expect(canBeTapped(target.element())).toBe(true);
    }
  });

  test.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229", { keyCode: 229 }],
  ])("an input method's Enter (%s) adds nothing", async (_, composing) => {
    await openApp([]);
    await openAdd("訂旅館");
    addBox()
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...composing }));
    await expect.element(addBox()).toHaveValue("訂旅館");
    expect(taskTitles()).toEqual([]);
  });

  test("a file Kushi must not change: the sheet says why, and keeps what is typed", async () => {
    const { vault, clock } = await openApp(NEWER);
    await expect.element(page.getByRole("alert")).toBeVisible();
    await userEvent.click(plus());
    await expect.poll(whySheet).toMatch(/更新 Kushi/);
    await expect.element(addBox()).toHaveAttribute("readonly");
    await expect.element(addButton()).not.toBeInTheDocument();
    clock.advance(5000);
    expect(vault.textOf(TASKS)).toBe(NEWER);
  });
});

describe("a task", () => {
  test("its box finishes it; its row has no ⋯, and the day under the title", async () => {
    await openApp(plan());
    await expect
      .element(page.getByRole("button", { name: "這個任務的選單" }))
      .not.toBeInTheDocument();
    expect(rows()).toEqual([
      [
        "今天",
        [
          ["回覆確認信", "12/21 過期"],
          ["列打包清單", ""],
        ],
      ],
      ["之後", [["確認燈光", "12/28 週一"]]],
    ]);
    const [title, day] = [".task-title", ".task-date"].map(
      (part) => rowOf("回覆確認信").element().querySelector(part) ?? panic(`no ${part}`),
    );
    expect(day?.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      title?.getBoundingClientRect().bottom ?? panic("no title"),
    );
    await userEvent.click(checkOf("列打包清單"));
    await expect.element(checkOf("列打包清單")).toBeChecked();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  test("its title opens a sheet, no keyboard yet; Enter in the title keeps it", async () => {
    const { vault, clock } = await openApp(plan());
    await openEdit("列打包清單");
    await expect.element(titleBox()).toHaveValue("列打包清單");
    await expect.element(titleBox()).not.toHaveFocus();
    await expect.element(inSheet("今天")).toHaveAttribute("aria-pressed", "true");
    await typeTitle("和行程{Enter}");
    await expect.element(editSheet()).not.toBeInTheDocument();
    await expect.element(taskOf("列打包清單和行程")).toHaveFocus();
    clock.advance(1000);
    await expect.poll(() => changesOf(vault, 1)).toEqual([{ title: "列打包清單和行程" }]);
  });

  test.each(WAYS_OUT)("%s closes the sheet and keeps the title", async (how) => {
    const { router } = await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行程");
    await leave(how, router);
    await expect.poll(taskTitles).toContain("列打包清單和行程");
    expect(addressOf(router)).toBe("/tasks");
  });

  test("Esc in the title leaves it as it was", async () => {
    const { vault, clock } = await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行程{Escape}");
    await expect.element(editSheet()).not.toBeInTheDocument();
    expect(taskTitles()).toContain("列打包清單");
    clock.advance(1000);
    expect(changesOf(vault, 1)).toEqual([]);
  });

  test("a day in the sheet moves it there, the title typed kept with it", async () => {
    const { vault, clock } = await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行程");
    await userEvent.click(inSheet("明天"));
    await expect.element(editSheet()).not.toBeInTheDocument();
    expect(rows()[1]).toEqual([
      "之後",
      [
        ["列打包清單和行程", "明天"],
        ["確認燈光", "12/28 週一"],
      ],
    ]);
    await expect.element(taskOf("列打包清單和行程")).toHaveFocus();
    clock.advance(1000);
    await expect
      .poll(() => changesOf(vault, 1))
      .toEqual([{ title: "列打包清單和行程" }, { day: "2026-12-24" }]);
    await openEdit("列打包清單和行程");
    await userEvent.click(inSheet("不排日期"));
    await expect.poll(() => rows()[2]).toEqual(["沒排日期", [["列打包清單和行程", ""]]]);
  });

  test("選日期… takes any other day", async () => {
    vi.spyOn(HTMLInputElement.prototype, "showPicker").mockReturnValue();
    await openApp([storedTask("寄草稿", { day: "2026-12-29" })]);
    await openEdit("寄草稿");
    // The day it is on is said there, and can still be changed.
    await userEvent.click(inSheet("12/29 週二"));
    const field = page.getByLabelText("日期", { exact: true });
    await expect.element(field).toHaveFocus();
    field.element().dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
    await userEvent.fill(field, "2026-12-30");
    await userEvent.click(inSheet("排到這天"));
    await expect.element(editSheet()).not.toBeInTheDocument();
    expect(rows()).toEqual([["之後", [["寄草稿", "12/30 週三"]]]]);
  });

  test("標成已取消 leaves it in its place; 已完成 has it later, with 改回未完成 and no days", async () => {
    const { router } = await openApp(plan());
    await openEdit("列打包清單");
    await userEvent.click(menuItem("標成已取消"));
    await expect.element(editSheet()).not.toBeInTheDocument();
    await expect.element(checkOf("列打包清單，已取消")).toBeChecked();
    expect(taskTitles()).toHaveLength(3);
    router.history.back();
    await router.navigate({ to: "/activity" });
    await router.navigate({ to: "/tasks" });
    await userEvent.click(page.getByRole("button", { name: "已完成" }));
    expect(finishedTasks()).toEqual([["列打包清單", "今天取消"]]);
    await openEdit("列打包清單");
    await expect.element(inSheet("今天")).not.toBeInTheDocument();
    await userEvent.click(menuItem("改回未完成"));
    await expect.poll(finishedTasks).toEqual([]);
    expect(taskTitles()).toHaveLength(3);
  });

  test("刪除 has a notice with 復原 clear of ＋, which puts it back", async () => {
    await openApp(plan());
    await openEdit("列打包清單");
    await userEvent.click(menuItem("刪除"));
    await expect.element(editSheet()).not.toBeInTheDocument();
    expect(textsOf(".notice-text")).toEqual(["已刪除「列打包清單」"]);
    expect(taskTitles()).toEqual(["回覆確認信", "確認燈光"]);
    expect(canBeTapped(undo().element())).toBe(true);
    expect(canBeTapped(plus().element())).toBe(true);
    const notice = document.querySelector(".notice") ?? panic("no notice");
    expect(notice.getBoundingClientRect().bottom).toBeLessThanOrEqual(boxOf(plus()).top);
    await userEvent.click(undo());
    expect(taskTitles()).toEqual(["回覆確認信", "列打包清單", "確認燈光"]);
  });

  test("a file that can no longer be changed: the sheet says why, what is typed still there", async () => {
    const { vault } = await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行程");
    vault.writeOutside(TASKS, NEWER);
    comeBack();
    await expect.poll(whySheet).toMatch(/更新 Kushi/);
    await expect.element(titleBox()).toHaveValue("列打包清單和行程");
    await expect.element(titleBox()).toHaveAttribute("readonly");
    await expect.element(menuItem("刪除")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(editSheet()).not.toBeInTheDocument();
    await openEdit("訂旅館");
    await expect.element(editSheet().getByRole("alert")).toBeVisible();
    expect(vault.textOf(TASKS)).toBe(NEWER);
  });

  test("a task added with Quick Add over the sheet shows at once behind it", async () => {
    await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行程");
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}k{/Shift}{/ControlOrMeta}");
    await expect.element(addSheet()).toBeVisible();
    await userEvent.keyboard("訂旅館{Enter}");
    await expect.element(addSheet()).not.toBeInTheDocument();
    expect(taskTitles()).toContain("訂旅館");
    await expect.element(titleBox()).toHaveValue("列打包清單和行程");
    await expect.element(titleBox()).toHaveFocus();
  });

  describe("the app going to the background", () => {
    const show = (state: DocumentVisibilityState) => {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const titles = (vault: MemoryVault) => changesOf(vault, 1)?.map(({ title }) => title);

    test("saves the title typed at once, the sheet staying as it is", async () => {
      const { vault, clock } = await openApp(plan());
      await openEdit("列打包清單");
      await typeTitle("和行");
      show("hidden");
      // The clock has not moved: it did not wait for the autosave.
      await expect.poll(() => titles(vault)).toEqual(["列打包清單和行"]);
      show("visible");
      await expect.element(titleBox()).toHaveValue("列打包清單和行");
      await expect.element(titleBox()).toHaveFocus();
      await userEvent.keyboard("程{Enter}");
      clock.advance(1000);
      await expect.poll(() => titles(vault)).toEqual(["列打包清單和行", "列打包清單和行程"]);
    });

    test.each([
      ["Esc", "{Escape}"],
      ["typing the old title again", "{Backspace}{Backspace}{Enter}"],
      ["leaving it blank", "{ControlOrMeta>}a{/ControlOrMeta}{Backspace}{Enter}"],
    ])("%s still leaves the title as it was before", async (_, keys) => {
      const { vault, clock } = await openApp(plan());
      await openEdit("列打包清單");
      await typeTitle("和行");
      show("hidden");
      await expect.poll(() => titles(vault)).toEqual(["列打包清單和行"]);
      show("visible");
      await userEvent.keyboard(keys);
      await expect.element(editSheet()).not.toBeInTheDocument();
      expect(taskTitles()).toContain("列打包清單");
      clock.advance(1000);
      await expect.poll(() => titles(vault)).toEqual(["列打包清單和行", "列打包清單"]);
    });

    test("with nothing typed, records nothing", async () => {
      const { vault } = await openApp(plan());
      await openEdit("列打包清單");
      show("hidden");
      await frame();
      expect(titles(vault)).toEqual([]);
    });

    test.runIf(inChromium)(
      "saves no half composed word, but the word once it is composed",
      async () => {
        const { vault } = await openApp(plan());
        await openEdit("列打包清單");
        await typeTitle("和");
        await compose("ㄒㄧㄥˊ");
        await expect.element(titleBox()).toHaveValue("列打包清單和ㄒㄧㄥˊ");
        show("hidden");
        await expect.poll(() => titles(vault)).toEqual(["列打包清單和"]);
        await expect.element(titleBox()).toHaveValue("列打包清單和ㄒㄧㄥˊ");
        await cdp().send("Input.insertText", { text: "行" });
        await expect.element(titleBox()).toHaveValue("列打包清單和行");
        await expect.poll(() => titles(vault)).toEqual(["列打包清單和", "列打包清單和行"]);
      },
    );
  });

  test.each([
    ["the next task's box", plan, "確認燈光"],
    ["the page's heading, none left", () => [storedTask("列打包清單")], undefined],
  ])("deleted on another device meanwhile, the focus goes to %s", async (_, tasks, next) => {
    const { vault, router } = await openApp(tasks());
    await openEdit("列打包清單");
    const gone = storedFile(vault).tasks.map((task) =>
      task.title === "列打包清單"
        ? {
            ...task,
            changes: [
              ...task.changes,
              { id: "gone", at: "2026-12-23T00:00:00.000Z", set: { deleted: true } },
            ],
          }
        : task,
    );
    vault.writeOutside(TASKS, tasksFileText(gone));
    const reads = vi.spyOn(vault, "readNote");
    comeBack();
    await expect.poll(() => reads.mock.results.length).toBeGreaterThan(0);
    await frame();
    await leave("a tap outside", router);
    await expect.poll(taskTitles).not.toContain("列打包清單");
    await expect
      .element(next === undefined ? page.getByRole("heading", { name: "任務" }) : checkOf(next))
      .toHaveFocus();
  });

  test("another device's change waits until the sheet is closed", async () => {
    const { vault } = await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行程");
    vault.writeOutside(TASKS, tasksFileText([...storedFile(vault).tasks, storedTask("別處加的")]));
    comeBack();
    await userEvent.keyboard("表{Enter}");
    await expect.poll(taskTitles).toContain("別處加的");
    expect(taskTitles()).toContain("列打包清單和行程表");
  });

  test.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229", { keyCode: 229 }],
  ])("an input method's Enter and Esc (%s) are its own", async (_, composing) => {
    await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行程");
    for (const key of ["Enter", "Escape"]) {
      titleBox()
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...composing }));
    }
    await expect.element(titleBox()).toHaveValue("列打包清單和行程");
    expect(taskTitles()).not.toContain("列打包清單和行程");
  });

  test("leaving the page with the sheet open keeps the title", async () => {
    const { router } = await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行程");
    await router.navigate({ to: "/activity" });
    await expect.element(plus()).not.toBeInTheDocument();
    await router.navigate({ to: "/tasks" });
    await expect.poll(taskTitles).toContain("列打包清單和行程");
  });
});

describe("the window crossing 720px", () => {
  const wideBox = () => page.getByRole("textbox", { name: "新增任務" });

  test("a new task half typed goes from the sheet to the box, and back, its day too", async () => {
    await openApp(plan());
    await openAdd("訂旅");
    await userEvent.click(addSheet().getByRole("button", { name: "明天" }));
    await showOnComputer();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(wideBox()).toHaveValue("訂旅");
    await expect.element(wideBox()).toHaveFocus();
    await expect.element(page.getByRole("button", { name: "日期：明天" })).toBeVisible();
    await userEvent.keyboard("館");
    await showOnPhone();
    await expect.element(addBox()).toHaveValue("訂旅館");
    await expect.element(addBox()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => rows()[1]?.[1]?.[0]).toEqual(["訂旅館", "明天"]);
  });

  test("a title half typed goes from the sheet to its place in the row, and back", async () => {
    const { vault, clock } = await openApp(plan());
    await openEdit("列打包清單");
    await typeTitle("和行");
    await showOnComputer();
    await expect.element(editSheet()).not.toBeInTheDocument();
    await expect.element(titleBox()).toHaveValue("列打包清單和行");
    await expect.element(titleBox()).toHaveFocus();
    await userEvent.keyboard("程");
    await showOnPhone();
    await expect.element(editSheet()).toBeVisible();
    await expect.element(titleBox()).toHaveValue("列打包清單和行程");
    await expect.element(titleBox()).toHaveFocus();
    clock.advance(1000);
    expect(changesOf(vault, 1)).toEqual([]);
    await userEvent.keyboard("{Enter}");
    expect(taskTitles()).toContain("列打包清單和行程");
  });

  test("a sheet with nothing typed only closes", async () => {
    await openApp(plan());
    await openEdit("列打包清單");
    await showOnComputer();
    await expect.element(editSheet()).not.toBeInTheDocument();
    await expect.element(titleBox()).not.toBeInTheDocument();
    await showOnPhone();
    await openAdd();
    await showOnComputer();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(wideBox()).toBeVisible();
    await showOnPhone();
    await expect.element(plus()).toBeVisible();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("the size of things", () => {
  const LONG = "https://kushi.test/一個沒有空格的很長很長很長的網址".repeat(3);

  test.each([390, 320])("nothing scrolls sideways at %ipx", async (width) => {
    await showOnPhone(width, 640);
    await openApp([storedTask(LONG, { day: "2026-12-21" }), ...plan()]);
    noSidewaysScroll();
    await openAdd(LONG);
    noSidewaysScroll();
    expect(boxOf(addSheet())).toMatchObject({ left: 0, width });
    await userEvent.keyboard("{Enter}");
    await openEdit("確認燈光");
    noSidewaysScroll();
    const body = document.querySelector(".bottom-sheet-body") ?? panic("no sheet");
    expect(body.scrollWidth).toBe(body.clientWidth);
  });

  test("the last task can be scrolled clear of ＋", async () => {
    await openApp(Array.from({ length: 30 }, (_, index) => storedTask(`任務${index + 1}號`)));
    window.scrollTo(0, document.documentElement.scrollHeight);
    const last = Array.from(document.querySelectorAll(".task-row")).at(-1) ?? panic("no row");
    await expect
      .poll(() => last.getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(boxOf(plus()).top);
  });

  // A touch screen over CDP: only Chromium.
  test.runIf(inChromium)("what a finger taps is at least 44px, what is typed 16px", async () => {
    await emulateTouchScreen();
    vi.spyOn(HTMLInputElement.prototype, "showPicker").mockReturnValue();
    await openApp([...plan(), storedTask("寄草稿", { status: "done" })]);
    const big = (element: Element) => {
      const { width, height } = element.getBoundingClientRect();
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
    };
    const all = (selector: string) => {
      const found = Array.from(document.querySelectorAll(selector));
      expect(found.length).toBeGreaterThan(0);
      return found;
    };
    all(".task-page button").forEach(big);
    all(".top-bar button").forEach(big);
    await openAdd("訂旅館");
    all("dialog[open] button").forEach(big);
    const size = (element: Element) => Number.parseFloat(getComputedStyle(element).fontSize);
    expect(size(addBox().element())).toBeGreaterThanOrEqual(16);
    await userEvent.keyboard("{Enter}");
    await openEdit("訂旅館");
    all("dialog[open] button").forEach(big);
    big(titleBox().element());
    expect(size(titleBox().element())).toBeGreaterThanOrEqual(16);
    await userEvent.click(inSheet("選日期…"));
    const field = page.getByLabelText("日期", { exact: true });
    big(field.element());
    expect(size(field.element())).toBeGreaterThanOrEqual(16);
    big(inSheet("排到這天").element());
    // An iPhone's wheels change the day at every turn: it waits for the button.
    await userEvent.fill(field, "2026-12-30");
    await expect.element(editSheet()).toBeVisible();
    await userEvent.click(menuItem("刪除"));
    big(undo().element());
  });

  test.runIf(inChromium)("a finger drags the sheet away", async () => {
    await emulateTouchScreen();
    await openApp(plan());
    await openAdd("訂旅館");
    const { top } = boxOf(addSheet());
    await touchDrag({ x: 195, y: top + 10 }, { x: 195, y: top + 220 });
    await expect.element(addSheet()).not.toBeInTheDocument();
  });

  test.runIf(inChromium)("Enter while composing is the input method's", async () => {
    await openApp([]);
    await openAdd("訂");
    await compose("ㄌㄩˇ");
    await cdp().send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Process",
      code: "Enter",
      windowsVirtualKeyCode: 229,
      nativeVirtualKeyCode: 229,
    });
    await expect.element(addBox()).toHaveValue("訂ㄌㄩˇ");
    await cdp().send("Input.insertText", { text: "旅" });
    await userEvent.keyboard("{Enter}");
    await expect.poll(taskTitles).toEqual(["訂旅"]);
  });
});
