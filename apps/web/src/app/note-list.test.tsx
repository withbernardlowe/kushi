import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock, type ManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { type Vault, VaultAccessFailed } from "@kushi/core/core/vault/index.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import { addressOf, renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A vault holding files last modified at the times given, and from then on at the clock's. */
const vaultWith = (
  files: Readonly<Record<string, Date>>,
  clock: ManualClock = createManualClock(),
): { readonly vault: MemoryVault; readonly clock: ManualClock } => {
  const vault = createMemoryVault({ name: "筆記庫", files: {} }, () => clock.now().getTime());
  for (const [path, modified] of Object.entries(files)) {
    vault.writeOutside(path, "原本的\n", modified);
  }
  return { vault, clock };
};

const open = (path: string, { vault, clock }: { vault: Vault; clock: ManualClock }) =>
  renderApp(path, fakeVaultSource({ start: { _tag: "Ready", vault } }), { clock });

/** The clock starts on Thursday 10 December 2026, 09:05. */
const EVERY_GROUP = {
  "舊/很久以前.md": new Date(2024, 2, 1),
  "年中.md": new Date(2026, 5, 1),
  "月初.md": new Date(2026, 11, 1),
  "這週.md": new Date(2026, 11, 8),
  "昨天的.md": new Date(2026, 11, 9, 20, 0),
  "10-projects/kushi/導航模式.md": new Date(2026, 11, 10, 8, 55),
  "圖.png": new Date(2026, 11, 10, 9, 0),
  ".obsidian/設定.md": new Date(2026, 11, 10, 9, 0),
};

const list = () => page.getByRole("navigation", { name: "筆記清單" });
/** The row of the note named `name`, whatever its time. */
const row = (name: string) => list().getByRole("link", { name: new RegExp(`^${name} `) });
const rows = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('nav[aria-label="筆記清單"] a'));
const names = () => rows().map((link) => link.firstChild?.textContent);
/** Each group on screen: its title, then its rows as `name|time`. */
const groups = () =>
  Array.from(document.querySelectorAll('nav[aria-label="筆記清單"] section'), (section) => [
    section.querySelector("h2")?.textContent,
    ...Array.from(section.querySelectorAll("a"), (link) =>
      Array.from(link.children, (part) => part.textContent).join("|"),
    ),
  ]);
/** 搜尋, above the list: hovered, it takes the pointer off the list. */
const search = () => page.getByRole("button", { name: /^搜尋/ });
/** The times that can be seen: one only a screen reader gets is drawn a pixel wide. */
const timesSeen = () =>
  rows().flatMap((link) => {
    const time = link.lastElementChild;
    return time !== null && time.getBoundingClientRect().width > 1 ? [time.textContent] : [];
  });
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const comeBack = () => window.dispatchEvent(new Event("focus"));

describe("the note list in the sidebar", () => {
  test("lists the vault's notes only, last modified first, in groups, each with its time", async () => {
    await open("/", vaultWith(EVERY_GROUP));
    await expect.poll(groups).toEqual([
      ["今天", "導航模式|10 分鐘"],
      ["昨天", "昨天的|昨天"],
      ["過去 7 天", "這週|12/8"],
      ["本月", "月初|12/1"],
      ["今年", "年中|6/1"],
      ["更早", "很久以前|2024/3"],
    ]);
  });

  test("a row says the note's name and time to a screen reader, and its whole path on hover", async () => {
    await open("/", vaultWith(EVERY_GROUP));
    await expect.element(list().getByRole("link", { name: "導航模式 10 分鐘" })).toBeVisible();
    await expect.element(row("導航模式")).toHaveAttribute("title", "10-projects/kushi/導航模式");
    await expect.element(row("年中")).toHaveAttribute("title", "年中");
  });

  test("a row shows its time only while the pointer is on it", async () => {
    await open("/n/年中.md", vaultWith(EVERY_GROUP));
    await expect.element(row("年中")).toHaveAttribute("aria-current", "page");
    await userEvent.hover(search());
    await expect.poll(timesSeen).toEqual([]);
    await userEvent.hover(row("這週"));
    await expect.poll(timesSeen).toEqual(["12/8"]);
    await userEvent.hover(search());
    await expect.poll(timesSeen).toEqual([]);
  });

  test("a note opened with a click hides its time again once the pointer leaves", async () => {
    await open("/", vaultWith(EVERY_GROUP));
    await userEvent.click(row("這週"));
    await expect.element(row("這週")).toHaveAttribute("aria-current", "page");
    await expect.poll(timesSeen).toEqual(["12/8"]);
    await userEvent.hover(search());
    await expect.poll(timesSeen).toEqual([]);
  });

  test("a row moved to from the keyboard shows its time", async () => {
    await open("/", vaultWith(EVERY_GROUP));
    await expect.poll(names).toHaveLength(6);
    await userEvent.hover(search());
    search().element().focus();
    // Past the two rows of filter chips.
    await userEvent.keyboard("{Tab>3/}");
    await expect.poll(timesSeen).toEqual(["10 分鐘"]);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.poll(timesSeen).toEqual(["12/8"]);
  });

  test("a click opens the note, which is then marked as the one open", async () => {
    const { router } = await open("/", vaultWith(EVERY_GROUP));
    await userEvent.click(row("導航模式"));
    await expect.poll(() => addressOf(router)).toBe("/n/10-projects/kushi/導航模式.md");
    await expect.element(row("導航模式")).toHaveAttribute("aria-current", "page");
    expect(document.querySelectorAll('nav[aria-label="筆記清單"] [aria-current]')).toHaveLength(1);
  });

  test("says it is listing until the vault is listed, then that a vault without notes has none", async () => {
    const { vault, clock } = vaultWith({ "圖.png": new Date(2026, 11, 1) });
    const gate = Promise.withResolvers<void>();
    const held: Vault = {
      ...vault,
      listTree: async () => {
        await gate.promise;
        return vault.listTree();
      },
    };
    await open("/", { vault: held, clock });
    await expect.element(list()).toHaveTextContent("正在列出筆記…");
    gate.resolve();
    await expect.element(list()).toHaveTextContent("還沒有筆記。");
    expect(list().element().textContent).toBe("還沒有筆記。");
  });

  test("says the notes could not be listed when the first listing fails, until one does not", async () => {
    const { vault, clock } = vaultWith({ "a.md": new Date(2026, 11, 1) });
    let reachable = false;
    const failing: Vault = {
      ...vault,
      listTree: async () => (reachable ? vault.listTree() : err(new VaultAccessFailed("no"))),
    };
    await open("/", { vault: failing, clock });
    await expect.element(list()).toHaveTextContent("沒辦法列出筆記。");
    expect(list().element().textContent).toBe("沒辦法列出筆記。");
    reachable = true;
    comeBack();
    await expect.poll(names).toEqual(["a"]);
    await expect.element(list()).not.toHaveTextContent("沒辦法列出筆記。");
  });
});

describe("a change to the vault", () => {
  test("a note saved in Kushi goes to the top", async () => {
    const opened = vaultWith(EVERY_GROUP);
    await open("/n/舊/很久以前.md", opened);
    await expect.poll(names).toHaveLength(6);
    await expect.poll(() => document.querySelector(".kushi-editor-text")).not.toBeNull();
    await userEvent.click(editor());
    await userEvent.keyboard("新");
    expect(names()[0]).toBe("導航模式");
    opened.clock.advance(1000);
    await expect.poll(() => groups()[0]).toEqual(["今天", "很久以前|剛剛", "導航模式|10 分鐘"]);
    expect(names()).toHaveLength(6);
  });

  test("a note saved goes to the top though this device's clock runs behind the vault's", async () => {
    const { vault, clock } = vaultWith({
      "a.md": new Date(2026, 11, 10, 9, 0),
      "b.md": new Date(2026, 11, 10, 10, 0),
    });
    const serverTime = new Date(2026, 11, 10, 10, 5).getTime();
    const ahead: Vault = {
      ...vault,
      writeNote: async (...write) => {
        const written = await vault.writeNote(...write);
        return written._tag === "Ok" ? ok({ ...written.value, modifiedAt: serverTime }) : written;
      },
    };
    await open("/n/a.md", { vault: ahead, clock });
    await expect.poll(names).toEqual(["b", "a"]);
    await expect.poll(() => document.querySelector(".kushi-editor-text")).not.toBeNull();
    await userEvent.click(editor());
    await userEvent.keyboard("新");
    clock.advance(1000);
    await expect.poll(names).toEqual(["a", "b"]);
  });

  test("a note opened and left as it was stays where it is", async () => {
    const opened = vaultWith(EVERY_GROUP);
    const { router } = await open("/n/舊/很久以前.md", opened);
    await expect.poll(names).toHaveLength(6);
    await userEvent.click(row("年中"));
    await expect.poll(() => addressOf(router)).toBe("/n/年中.md");
    opened.clock.advance(5000);
    expect(names().at(-1)).toBe("很久以前");
  });

  test("a note made with ＋ 新增筆記 comes first", async () => {
    await open("/", vaultWith(EVERY_GROUP));
    await expect.poll(names).toHaveLength(6);
    await userEvent.click(page.getByRole("button", { name: "新增筆記", exact: true }));
    await expect.poll(() => groups()[0]).toEqual(["今天", "未命名|剛剛", "導航模式|10 分鐘"]);
    await expect.element(row("未命名")).toHaveAttribute("aria-current", "page");
  });

  test("a note renamed keeps its place and its time", async () => {
    await open("/n/年中.md", vaultWith(EVERY_GROUP));
    await expect.element(row("年中")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "這篇筆記的選單" }));
    await userEvent.click(page.getByRole("menuitem", { name: "改名", exact: true }));
    await expect.element(page.getByRole("textbox", { name: "筆記名稱" })).toHaveFocus();
    await userEvent.keyboard("半年前{Enter}");
    await expect.poll(() => groups()[4]).toEqual(["今年", "半年前|6/1"]);
    expect(names()[0]).toBe("導航模式");
  });

  test("made outside Kushi, shows on coming back: one modified first, one deleted gone", async () => {
    const opened = vaultWith(EVERY_GROUP);
    await open("/", opened);
    await expect.poll(names).toHaveLength(6);
    opened.vault.writeOutside("年中.md", "Obsidian 改的\n");
    opened.vault.deleteOutside("這週.md");
    comeBack();
    await expect.poll(names).toEqual(["年中", "導航模式", "昨天的", "月初", "很久以前"]);
  });
});

describe("as time passes", () => {
  test("the times shown follow the clock", async () => {
    const opened = vaultWith(EVERY_GROUP);
    await open("/", opened);
    await expect.poll(() => groups()[0]).toEqual(["今天", "導航模式|10 分鐘"]);
    opened.clock.advance(MINUTE);
    await expect.poll(() => groups()[0]).toEqual(["今天", "導航模式|11 分鐘"]);
    opened.clock.advance(HOUR);
    await expect.poll(() => groups()[0]).toEqual(["今天", "導航模式|1 小時"]);
  });

  test("the groups follow the date: at midnight today's notes become yesterday's", async () => {
    const opened = vaultWith(EVERY_GROUP, createManualClock(new Date(2026, 11, 10, 23, 59, 30)));
    await open("/", opened);
    await expect.poll(() => groups()[0]).toEqual(["今天", "導航模式|15 小時"]);
    opened.clock.advance(30_000);
    await expect
      .poll(() => groups().slice(0, 2))
      .toEqual([
        ["昨天", "導航模式|昨天"],
        ["過去 7 天", "昨天的|12/9", "這週|12/8"],
      ]);
  });
});

/** `count` notes named 1, 2, 3…, the first the last modified. */
const many = (count: number) =>
  vaultWith(
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `${index + 1}.md`,
        new Date(2026, 10, 1, 0, -index),
      ]),
    ),
  );

const scrollToEnd = () => rows().at(-1)?.scrollIntoView({ block: "end" });

describe("a vault of many notes", () => {
  test("is listed a batch at a time, the next one as the list is scrolled to its end", async () => {
    await open("/", many(150));
    await expect.poll(names).toHaveLength(60);
    scrollToEnd();
    await expect.poll(names).toHaveLength(120);
    scrollToEnd();
    await expect.poll(names).toHaveLength(150);
    expect(names()).toEqual(Array.from({ length: 150 }, (_, index) => `${index + 1}`));
  });

  test("↓ on the last row listed goes on to the next batch", async () => {
    await open("/", many(70));
    await expect.poll(names).toHaveLength(60);
    rows()[0]?.focus();
    await userEvent.keyboard("{End}{ArrowDown}");
    await expect.element(row("61")).toHaveFocus();
  });
});

describe("the keyboard", () => {
  test("the list is one Tab stop, moved in with ↑ ↓ Home End, Enter opening the note", async () => {
    const { router } = await open("/", vaultWith(EVERY_GROUP));
    await expect.poll(names).toHaveLength(6);
    search().element().focus();
    // Past the two rows of filter chips.
    await userEvent.keyboard("{Tab>3/}");
    await expect.element(row("導航模式")).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(row("導航模式")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.element(row("這週")).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(row("昨天的")).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect.element(row("很久以前")).toHaveFocus();
    await userEvent.keyboard("{Home}");
    await expect.element(row("導航模式")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Tab}");
    await expect.element(page.getByRole("button", { name: "新增筆記", exact: true })).toHaveFocus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(row("昨天的")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/昨天的.md");
  });

  test("the Tab stop is the open note until the list is moved in", async () => {
    await open("/n/月初.md", vaultWith(EVERY_GROUP));
    await expect.element(row("月初")).toHaveAttribute("tabindex", "0");
    expect(rows().filter((link) => link.tabIndex === 0)).toHaveLength(1);
  });

  test("the focus stays on a note that moves to another group", async () => {
    const opened = vaultWith(EVERY_GROUP);
    await open("/", opened);
    await expect.element(row("年中")).toBeVisible();
    row("年中").element().focus();
    opened.vault.writeOutside("年中.md", "Obsidian 改的\n");
    comeBack();
    await vi.waitFor(() => expect(names()[0]).toBe("年中"));
    await expect.element(row("年中")).toHaveFocus();
  });
});
