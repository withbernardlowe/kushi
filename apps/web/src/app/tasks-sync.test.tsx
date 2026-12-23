import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import {
  addTask,
  changeTask,
  emptyTasksFile,
  parseTasksFile,
  type TaskEdit,
  type TasksFile,
  taskStorePath,
  writeTasksFile,
} from "@kushi/core/core/tasks/index.ts";
import { createAutosaveGroup } from "@kushi/core/core/saving/index.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  createMemoryServerVault,
  ServerUnreachable,
  type ServerVault,
} from "@kushi/core/sync/index.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { fileSystemVault } from "../adapters/file-system-vault.ts";
import { kushiServerAdapter } from "../adapters/kushi-server-vault.ts";
import { memoryCache } from "../adapters/local-cache.ts";
import { inChromium } from "../editor/view/testing.ts";
import { createNotices } from "./notice/notices.ts";
import { createTaskStore } from "./tasks/task-store.ts";
import { storedIn, taskTitles } from "./tasks/testing.ts";
import { renderApp, unmountApps } from "./testing.tsx";

const TASKS = notePath(taskStorePath);

beforeEach(() => localStorage.clear());
afterEach(unmountApps);

const read = (text: string): TasksFile => {
  const parsed = parseTasksFile(text);
  return parsed._tag === "Ok" ? parsed.value : panic("not a tasks file", parsed.error);
};

/** The time `hour` hours into 23 December 2026, when these tests take place. */
const at = (hour: number) => new Date(2026, 11, 23, hour);

/** `file` with a task added on the other device, whose ID is its title. */
const added = (file: TasksFile, title: string, hour = 8): TasksFile =>
  addTask(file, { id: title, title, day: null }, { at: at(hour), changeId: `add-${title}` });

const HOTEL = added(emptyTasksFile, "訂旅館", 7);

/** The app at `path`, at 09:00, on a Kushi server whose tasks file is `start`, and another device. */
const openApp = async (start?: TasksFile, path = "/tasks") => {
  const memory = createMemoryServerVault({
    files: {
      "想法.md": "# 想法\n",
      ...(start === undefined ? {} : { [TASKS]: writeTasksFile(start) }),
    },
  });
  let reachable = true;
  const guarded =
    <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
    async (...args: A) =>
      reachable ? call(...args) : err(new ServerUnreachable("offline"));
  const server: ServerVault = {
    ...memory,
    list: guarded(memory.list),
    changesSince: guarded(memory.changesSince),
    read: guarded(memory.read),
    readMany: guarded(memory.readMany),
    write: guarded(memory.write),
    create: guarded(memory.create),
    report: guarded(memory.report),
  };
  const events = new EventTarget();
  const clock = createManualClock(at(9));
  const cache = memoryCache();
  const { vault, capabilities } = kushiServerAdapter("日記本", server, {
    cache,
    events,
    now: clock.now,
  });
  const setReachable = (value: boolean) => {
    reachable = value;
    events.dispatchEvent(new Event(value ? "online" : "offline"));
  };
  await renderApp(path, fakeVaultSource({ start: { _tag: "Ready", vault, capabilities } }), {
    clock,
  });
  await expect.poll(() => memory.subscribers()).toBe(1);

  const phone = memory.asDevice("phone");
  const onServer = async () => {
    const file = await phone.read(TASKS);
    return file._tag === "Ok"
      ? { text: new TextDecoder().decode(file.value.content), version: file.value.version }
      : undefined;
  };
  /** The other device changes the tasks on the server. */
  const changeThere = async (change: (file: TasksFile) => TasksFile) => {
    const now = await onServer();
    const bytes = encodeUtf8(
      writeTasksFile(change(now === undefined ? emptyTasksFile : read(now.text))),
    );
    const written = await (now === undefined
      ? phone.create(TASKS, bytes)
      : phone.write(TASKS, bytes, now.version));
    if (written._tag === "Err") panic("the other device did not write", written.error);
  };
  const tasksOnServer = async () => storedIn((await onServer())?.text).tasks;
  const titlesOnServer = async () => (await tasksOnServer()).map(({ title }) => title).toSorted();
  const filesOnServer = async () => {
    const listing = await phone.list();
    return listing._tag === "Ok"
      ? listing.value.entries
          .flatMap(({ kind, path: each }) => (kind === "file" ? [each] : []))
          .toSorted()
      : panic("the server does not list", listing.error);
  };
  return {
    vault,
    cache,
    clock,
    changeThere,
    tasksOnServer,
    titlesOnServer,
    filesOnServer,
    goOffline: () => setReachable(false),
    comeBack: () => setReachable(true),
  };
};

const input = () => page.getByRole("textbox", { name: "新增任務" });
const add = async (...titles: readonly string[]) => {
  await userEvent.click(input());
  for (const title of titles) await userEvent.keyboard(`${title}{Enter}`);
};
/** The titles on the page, whatever their order. */
const titlesHere = () => taskTitles().map(String).toSorted();
const sorted = (...titles: readonly string[]) => titles.toSorted();

describe.each(["online", "offline"] as const)("%s, two devices changing the tasks", (how) => {
  /** Opens the app on `start`; `here` and `there` happen without either seeing the other. */
  const both = async (
    start: TasksFile | undefined,
    here: () => Promise<void>,
    there: (file: TasksFile) => TasksFile,
  ) => {
    const app = await openApp(start);
    await expect.element(input()).toBeVisible();
    await expect.poll(taskTitles).toHaveLength(start?.tasks.length ?? 0);
    if (how === "offline") app.goOffline();
    await here();
    // Online, the change here is not written yet when the other device's comes.
    if (how === "offline") {
      app.clock.advance(1000);
      await expect.poll(() => app.vault.remote.pending()).toBe(1);
    }
    await app.changeThere(there);
    if (how === "offline") app.comeBack();
    else app.clock.advance(1000);
    return app;
  };

  test("each adding one: both have both, with no conflict copy", async () => {
    const app = await both(
      HOTEL,
      () => add("買票"),
      (file) => added(file, "打包"),
    );
    await expect.poll(app.titlesOnServer).toEqual(sorted("訂旅館", "買票", "打包"));
    await expect.poll(titlesHere).toEqual(sorted("訂旅館", "買票", "打包"));
    expect(await app.filesOnServer()).toEqual(sorted("想法.md", TASKS));
    // And what is added next goes on from there.
    await add("換錢");
    app.clock.advance(1000);
    await expect.poll(app.titlesOnServer).toEqual(sorted("訂旅館", "買票", "打包", "換錢"));
  });

  test("each making the file: it is made one", async () => {
    const app = await both(
      undefined,
      () => add("買票"),
      (file) => added(file, "打包"),
    );
    await expect.poll(app.titlesOnServer).toEqual(sorted("買票", "打包"));
    await expect.poll(titlesHere).toEqual(sorted("買票", "打包"));
    expect(await app.filesOnServer()).toEqual(sorted("想法.md", TASKS));
  });
});

/** The task store as another part of the page uses it: the page has no way yet to edit a task. */
const storeOn = async (vault: Parameters<typeof createTaskStore>[0]["vault"], hour: number) => {
  const clock = createManualClock(at(hour));
  const store = createTaskStore({
    vault,
    clock,
    autosaves: createAutosaveGroup(),
    notices: createNotices(clock),
  });
  await store.read();
  return store;
};
const taskIn = (file: TasksFile) => file.tasks[0] ?? panic("no task");

describe.each(["online", "offline"] as const)("%s, two devices changing one task", (how) => {
  const both = async (hour: number, here: TaskEdit, there: TaskEdit, thereHour: number) => {
    const app = await openApp(HOTEL);
    await expect.poll(taskTitles).toEqual(["訂旅館"]);
    if (how === "offline") app.goOffline();
    const store = await storeOn(app.vault, hour);
    store.change("訂旅館", here);
    if (how === "offline") await store.flush();
    await app.changeThere((file) =>
      changeTask(file, "訂旅館", there, { at: at(thereHour), changeId: "there" }),
    );
    if (how === "offline") app.comeBack();
    else await store.flush();
    await expect.poll(async () => (await app.tasksOnServer())[0]?.changes).toHaveLength(3);
    await store.read();
    expect(await app.filesOnServer()).toEqual(sorted("想法.md", TASKS));
    return { app, task: taskIn(store.getSnapshot().file), store };
  };

  test("its day here and its status there: both stay", async () => {
    const { task } = await both(10, { day: "2026-12-28" }, { status: "done" }, 11);
    expect(task).toMatchObject({ day: "2026-12-28", status: "done" });
  });

  test("its title on both: the later one, the earlier among its changes", async () => {
    const { task } = await both(10, { title: "訂民宿" }, { title: "訂青年旅館" }, 11);
    expect(task.title).toBe("訂青年旅館");
    expect(task.changes.map(({ set }) => set.title)).toEqual(["訂旅館", "訂民宿", "訂青年旅館"]);
  });

  test("deleted there: it does not come back, here or on the server", async () => {
    const { app, task } = await both(12, { title: "訂民宿" }, { deleted: true }, 11);
    expect(task.deleted).toBe(true);
    await expect.poll(taskTitles).toEqual([]);
    expect((await app.tasksOnServer())[0]).toMatchObject({ deleted: true });
  });

  test("a change made after that is the last one, with the clock here behind", async () => {
    const { store } = await both(6, { day: "2026-12-28" }, { title: "別處改的" }, 11);
    store.change("訂旅館", { title: "這裡改的" });
    expect(taskIn(store.getSnapshot().file).title).toBe("這裡改的");
  });
});

describe("a change another device makes", () => {
  test("shows on the open task page, what is typed staying as it is", async () => {
    const app = await openApp(HOTEL);
    await expect.poll(taskTitles).toEqual(["訂旅館"]);
    await userEvent.click(input());
    await userEvent.keyboard("打到一半{ArrowLeft}");
    await app.changeThere((file) => added(file, "打包"));
    await expect.poll(titlesHere).toEqual(sorted("訂旅館", "打包"));
    await expect.element(input()).toHaveFocus();
    await userEvent.keyboard("了");
    await expect.element(input()).toHaveValue("打到一了半");
  });

  // A composition over CDP (docs/agents/editor-input.md): only Chromium.
  test.runIf(inChromium)("nor does it end a composition", async () => {
    const app = await openApp(HOTEL);
    await expect.poll(taskTitles).toEqual(["訂旅館"]);
    await userEvent.click(input());
    const ended = vi.fn<() => void>();
    input().element().addEventListener("compositionend", ended);
    await cdp().send("Input.imeSetComposition", {
      text: "ㄌㄩˇ",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await app.changeThere((file) => added(file, "打包"));
    await expect.poll(titlesHere).toEqual(sorted("訂旅館", "打包"));
    expect(ended).not.toHaveBeenCalled();
    await cdp().send("Input.insertText", { text: "旅" });
    await expect.element(input()).toHaveValue("旅");
  });
});

test("the tasks can be seen and added to offline, on a device that never opened the task page", async () => {
  const app = await openApp(HOTEL, "/");
  await expect.element(page.getByText("想法").first()).toBeVisible();
  // Downloaded once the vault is listed, with nothing to show for it.
  await expect.poll(() => app.cache.readNote(TASKS)).toBeDefined();
  app.goOffline();
  await userEvent.click(page.getByRole("complementary").getByRole("link", { name: "任務" }));
  await expect.poll(taskTitles).toEqual(["訂旅館"]);
  await add("買票");
  app.clock.advance(1000);
  await expect.poll(() => app.vault.remote.pending()).toBe(1);
  app.comeBack();
  await expect.poll(app.titlesOnServer).toEqual(sorted("訂旅館", "買票"));
});

test("two tabs on one folder, both writing at once, keep what each added", async () => {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle("tasks-two-tabs", { create: true });
  try {
    const tabs = await Promise.all([9, 10].map((hour) => storeOn(fileSystemVault(folder), hour)));
    for (const round of ["一", "二", "三"]) {
      tabs.forEach((store, tab) => store.add(`${round}${tab}`, null));
      await Promise.all(tabs.map((store) => store.flush()));
    }
    const file = await fileSystemVault(folder).readNote(TASKS);
    const titles = file._tag === "Ok" ? read(file.value.text).tasks.map(({ title }) => title) : [];
    expect(titles.toSorted()).toEqual(sorted("一0", "一1", "二0", "二1", "三0", "三1"));
  } finally {
    await root.removeEntry("tasks-two-tabs", { recursive: true });
  }
});
