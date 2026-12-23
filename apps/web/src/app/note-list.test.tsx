import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fileSystemVault } from "../adapters/file-system-vault.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createManualClock, type ManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { type Vault, VaultAccessFailed } from "@kushi/core/core/vault/index.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import {
  addressOf,
  comeBack,
  previewsShown,
  renderApp,
  subfolderChip,
  unmountApps,
  withHeldReads,
} from "./testing.tsx";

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
const partOf = (link: Element, part: "name" | "preview" | "where" | "folder" | "time") =>
  link.querySelector<HTMLElement>(`.note-list-${part}`);
const names = () => rows().map((link) => partOf(link, "name")?.textContent);
/** The third line of each row as it is drawn, 「目錄 · 時間」: not the whole folder a screen reader says. */
const places = () =>
  rows().map((link) =>
    Array.from(partOf(link, "where")?.children ?? [])
      .filter((part) => !part.matches(".note-list-folder-said, .note-list-folder-cut"))
      .map((part) => part.textContent)
      .join(""),
  );
/** Each group on screen: its title, then its rows as `name|time`. */
const groups = () =>
  Array.from(document.querySelectorAll('nav[aria-label="筆記清單"] section'), (section) => [
    section.querySelector("h2")?.textContent,
    ...Array.from(section.querySelectorAll("a"), (link) =>
      [partOf(link, "name"), partOf(link, "time")].map((part) => part?.textContent).join("|"),
    ),
  ]);
/** 搜尋, above the list: hovered, it takes the pointer off the list. */
const search = () => page.getByRole("button", { name: /^搜尋/ });
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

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

  test("a row says the note's name, first line, folder and time to a screen reader, and its whole path on hover", async () => {
    await open("/", vaultWith(EVERY_GROUP));
    await expect
      .element(
        list().getByRole("link", {
          name: "導航模式 原本的 10-projects / kushi 10 分鐘",
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(row("導航模式")).toHaveAttribute("title", "10-projects/kushi/導航模式");
    await expect.element(row("年中")).toHaveAttribute("title", "年中");
  });

  test("a row always shows the note's folder and time, the folder as seen from the filter folder", async () => {
    await open("/", vaultWith(EVERY_GROUP));
    await expect
      .poll(places)
      .toEqual(["10-projects / kushi · 10 分鐘", "昨天", "12/8", "12/1", "6/1", "舊 · 2024/3"]);
    await userEvent.click(subfolderChip("10-projects"));
    await expect.poll(places).toEqual(["kushi · 10 分鐘"]);
    await userEvent.click(subfolderChip("kushi"));
    await expect.poll(places).toEqual(["10 分鐘"]);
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

describe("a folder too long for its row", () => {
  const TODAY = new Date(2026, 11, 10, 8, 55);
  const place = () => places()[0];
  const only = () => rows()[0] ?? panic("no row");
  const drawn = (part: "folder" | "time") => partOf(only(), part) ?? panic(`no ${part}`);
  const isCut = (element: Element) => element.scrollWidth > element.clientWidth;
  const sidebar = () => document.querySelector<HTMLElement>(".app-shell") ?? panic("no shell");
  /** The sidebar `width` px wide. */
  const resizeSidebar = (width: number) =>
    sidebar().style.setProperty("--sidebar-width", `${width}px`);
  /** The whole time is in the row. */
  const expectTimeSeen = () => {
    const time = drawn("time");
    expect(isCut(time)).toBe(false);
    expect(time.getBoundingClientRect().right).toBeLessThanOrEqual(
      only().getBoundingClientRect().right,
    );
  };

  test("loses whole folders from the front, as few as will do, the time in view", async () => {
    await open("/", vaultWith({ "10-magazine/2026-春季/印刷與紙張/a.md": TODAY }));
    await expect.poll(place).toBe("… / 2026-春季 / 印刷與紙張 · 10 分鐘");
    expect(isCut(drawn("folder"))).toBe(false);
    expectTimeSeen();
  });

  test("is still said whole, and is whole in the title", async () => {
    await open("/", vaultWith({ "10-magazine/2026-春季/印刷與紙張/a.md": TODAY }));
    await expect.poll(place).toMatch(/^… /);
    await expect
      .element(
        list().getByRole("link", {
          name: "a 原本的 10-magazine / 2026-春季 / 印刷與紙張 10 分鐘",
          exact: true,
        }),
      )
      .toBeVisible();
    expect(only().title).toBe("10-magazine/2026-春季/印刷與紙張/a");
  });

  test("ends in … only when the folder nearest the note does not fit by itself", async () => {
    const long = "很長很長的目錄名稱很長很長的目錄名稱";
    await open("/", vaultWith({ [`甲/${long}/a.md`]: TODAY, [`${long}/b.md`]: TODAY }));
    await expect.poll(places).toEqual([`… / ${long} · 10 分鐘`, `${long} · 10 分鐘`]);
    expect(isCut(drawn("folder"))).toBe(true);
    expectTimeSeen();
  });

  test("shows more or less of itself as the sidebar's width changes", async () => {
    await open("/", vaultWith({ "10-magazine/2026-春季/印刷與紙張/a.md": TODAY }));
    await expect.poll(place).toBe("… / 2026-春季 / 印刷與紙張 · 10 分鐘");
    resizeSidebar(180);
    await expect.poll(place).toBe("… / 印刷與紙張 · 10 分鐘");
    resizeSidebar(400);
    await expect.poll(place).toBe("10-magazine / 2026-春季 / 印刷與紙張 · 10 分鐘");
    resizeSidebar(240);
    await expect.poll(place).toBe("… / 2026-春季 / 印刷與紙張 · 10 分鐘");
  });

  test("shows less of itself as the font gets wider", async () => {
    await open("/", vaultWith({ "10-magazine/2026-春季/印刷與紙張/a.md": TODAY }));
    await expect.poll(place).toBe("… / 2026-春季 / 印刷與紙張 · 10 分鐘");
    sidebar().style.setProperty("--ui-meta", "400 15px/14px monospace");
    await expect.poll(place).toBe("… / 印刷與紙張 · 10 分鐘");
  });

  test("shows less of itself as the time gets longer", async () => {
    const opened = vaultWith({ "專案/a.md": TODAY });
    await open("/", opened);
    await expect.poll(place).toBe("專案 · 10 分鐘");
    // Exactly wide enough for the whole of it, with 「9 小時」 and nothing longer.
    unmountApps();
    const deep = vaultWith({ "一二三/四五六/a.md": new Date(2026, 11, 10, 9, 4) });
    await open("/", deep);
    await expect.poll(place).toBe("一二三 / 四五六 · 1 分鐘");
    const where = partOf(only(), "where") ?? panic("no line");
    const used = drawn("time").getBoundingClientRect().right - where.getBoundingClientRect().left;
    const spare = where.getBoundingClientRect().width - used;
    resizeSidebar(240 - spare + 2);
    await expect.poll(() => where.getBoundingClientRect().width).toBeCloseTo(used + 2, 0);
    expect(place()).toBe("一二三 / 四五六 · 1 分鐘");
    deep.clock.advance(9 * MINUTE);
    await expect.poll(place).toBe("… / 四五六 · 10 分鐘");
  });

  test("a list of many settles at once, and is measured again only when something changes", async () => {
    const errors: string[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.message);
    window.addEventListener("error", onError);
    onTestFinished(() => window.removeEventListener("error", onError));
    const opened = vaultWith(
      Object.fromEntries(
        Array.from({ length: 60 }, (_, index) => [
          `10-magazine/2026-春季/印刷與紙張/${index}.md`,
          TODAY,
        ]),
      ),
    );
    await open("/", opened);
    const all = (text: string) => Array.from({ length: 60 }, () => text);
    await expect.poll(places).toEqual(all("… / 2026-春季 / 印刷與紙張 · 10 分鐘"));
    await expect.poll(() => previewsShown()["0"]).toBe("原本的");
    const lines = document.querySelector('nav[aria-label="筆記清單"]') ?? panic("no list");
    let changes = 0;
    const changed = new MutationObserver((records) => {
      changes += records.filter(({ target }) =>
        (target instanceof Element ? target : target.parentElement)?.closest(".note-list-where"),
      ).length;
    });
    changed.observe(lines, { subtree: true, childList: true, characterData: true });
    const frames = async (count: number) => {
      for (let frame = 0; frame < count; frame += 1) {
        await new Promise((resolve) => {
          requestAnimationFrame(resolve);
        });
      }
    };
    await frames(5);
    expect(changes).toBe(0);
    resizeSidebar(180);
    await frames(5);
    expect(places()).toEqual(all("… / 印刷與紙張 · 10 分鐘"));
    // Once for each row.
    expect(changes).toBe(60);
    expect(errors).toEqual([]);
  });
});

describe("the preview of a note", () => {
  const TODAY = new Date(2026, 11, 10, 8, 55);
  /** A vault of these notes, by name, each with its text. */
  const vaultOf = (texts: Readonly<Record<string, string>>) => {
    const { vault, clock } = vaultWith({});
    for (const [name, text] of Object.entries(texts)) vault.writeOutside(`${name}.md`, text, TODAY);
    return { vault, clock };
  };

  test("the names come first, the first line of each body once read, the rows 68px high all along", async () => {
    const { vault, clock } = vaultOf({
      打包清單: "---\ntags: x\n---\n# 打包清單\n\n- [ ] 廚房的東西**先收**\n",
      明年想做的事: "# 明年想做的事\n",
    });
    const held = withHeldReads(vault);
    held.hold();
    await open("/", { vault: held.vault, clock });
    await expect.poll(held.heldReads).toBe(2);
    expect(previewsShown()).toEqual({ 打包清單: "", 明年想做的事: "" });
    const heights = () => rows().map((link) => link.getBoundingClientRect().height);
    expect(heights()).toEqual([68, 68]);
    held.releaseReads();
    await expect
      .poll(previewsShown)
      .toEqual({ 打包清單: "廚房的東西先收", 明年想做的事: "沒有內文" });
    expect(heights()).toEqual([68, 68]);
  });

  test("a note saved in Kushi has its new first line, the old one shown until then", async () => {
    const { vault, clock } = vaultOf({ a: "舊的第一行\n", b: "乙\n" });
    const held = withHeldReads(vault);
    await open("/n/a.md", { vault: held.vault, clock });
    await expect.poll(previewsShown).toEqual({ a: "舊的第一行", b: "乙" });
    await expect.poll(() => document.querySelector(".kushi-editor-text")).not.toBeNull();
    held.hold();
    await userEvent.click(editor());
    await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}改了");
    clock.advance(1000);
    // Only the note written is read again.
    await expect.poll(held.heldReads).toBe(1);
    expect(previewsShown()).toEqual({ a: "舊的第一行", b: "乙" });
    held.releaseReads();
    await expect.poll(previewsShown).toEqual({ a: "改了舊的第一行", b: "乙" });
  });

  test("a note changed outside Kushi has its new first line on coming back, the others not read again", async () => {
    const { vault, clock } = vaultOf({ a: "甲\n", b: "乙\n" });
    const held = withHeldReads(vault);
    await open("/", { vault: held.vault, clock });
    await expect.poll(previewsShown).toEqual({ a: "甲", b: "乙" });
    held.hold();
    vault.writeOutside("b.md", "Obsidian 改的\n", TODAY);
    comeBack();
    await expect.poll(held.heldReads).toBe(1);
    held.releaseReads();
    await expect.poll(previewsShown).toEqual({ a: "甲", b: "Obsidian 改的" });
  });

  test("a note that could not be read stays blank, and is read again on coming back", async () => {
    const { vault, clock } = vaultOf({ a: "甲\n" });
    let readable = false;
    const failing: Vault = {
      ...vault,
      readNote: async (path) =>
        readable ? vault.readNote(path) : err(new VaultAccessFailed("no")),
    };
    await open("/", { vault: failing, clock });
    await expect.poll(previewsShown).toEqual({ a: "" });
    readable = true;
    comeBack();
    await expect.poll(previewsShown).toEqual({ a: "甲" });
  });

  test("only the notes in view or about to be are read, the others once scrolled to", async () => {
    const { vault, clock } = many(200);
    const read = new Set<string>();
    const counting: Vault = {
      ...vault,
      readNote: async (path) => {
        read.add(path);
        return vault.readNote(path);
      },
    };
    await open("/", { vault: counting, clock });
    await expect.poll(() => previewsShown()["1"]).toBe("原本的");
    // As high as the list is, and as much again above and below it.
    const height = document.querySelector(".sidebar-body")?.clientHeight ?? 0;
    const most = Math.ceil((2 * height) / (rows()[0]?.getBoundingClientRect().height ?? 1)) + 1;
    await expect.poll(() => previewsShown()["8"]).toBe("原本的");
    expect(read.size).toBeLessThanOrEqual(most);
    expect(most).toBeLessThan(60);
    expect(previewsShown()["60"]).toBe("");
    scrollToEnd();
    await expect
      .poll(() => {
        // Rows that come near soon after others wait a moment to be read.
        clock.advance(100);
        return previewsShown()["60"];
      })
      .toBe("原本的");
    expect(read.size).toBeLessThan(200);
  });

  test("a folder on the computer has them too (本機模式)", async () => {
    const name = `預覽-${crypto.randomUUID()}`;
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(name, { create: true });
    const file = await folder.getFileHandle("打包清單.md", { create: true });
    const writable = await file.createWritable();
    await writable.write("# 打包清單\n\n書分三箱裝。\n");
    await writable.close();
    await open("/", { vault: fileSystemVault(folder), clock: createManualClock() });
    await expect.poll(previewsShown).toEqual({ 打包清單: "書分三箱裝。" });
    unmountApps();
    await root.removeEntry(name, { recursive: true });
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
    // Tall enough for every row: Firefox makes what scrolls a Tab stop of its own.
    await page.viewport(1280, 1000);
    const { router } = await open("/", vaultWith(EVERY_GROUP));
    await expect.poll(names).toHaveLength(6);
    search().element().focus();
    // Past the 任務 row and the two rows of filter chips.
    await userEvent.keyboard("{Tab>4/}");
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
