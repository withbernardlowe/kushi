import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { indexedDbDiagnosticStore } from "../adapters/diagnostic-store.ts";
import { createDiagnostics } from "../adapters/diagnostics.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { pathToken } from "@kushi/core/sync/diagnostics/index.ts";
import { addressOf, comeBack, renderApp, showOnPhone, unmountApps } from "./testing.tsx";

// Finding a file by its path token (路徑代號), in local mode; a vault on a
// server is in diagnostics.test.tsx.

afterEach(unmountApps);

const LONG = "附件/一個放得很深而且名字很長的目錄/再下一層也很長的目錄/封面照片的最後定稿版本.png";

/** The app on a vault of local mode, the quick switcher open. */
const openSwitcher = async () => {
  const database = `diagnostics-${crypto.randomUUID()}`;
  onTestFinished(() => {
    unmountApps();
    indexedDB.deleteDatabase(database);
  });
  const diagnostics = createDiagnostics({
    environment: "development",
    commit: undefined,
    fetch: async () => panic("local mode asks no server"),
    settings: { read: () => undefined, write: () => undefined },
    store: indexedDbDiagnosticStore({ database }),
    lock: database,
  });
  const pathKey = vi.spyOn(diagnostics, "pathKey");
  const vault = createMemoryVault({
    name: "筆記庫",
    files: { "想法.md": "# 想法\n", "工作/規劃.md": "# 規劃\n", [LONG]: new Uint8Array([1]) },
  });
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  const { router } = await renderApp("/n/想法.md", source, { diagnostics });
  const reopen = async () => {
    await userEvent.keyboard("{ControlOrMeta>}o{/ControlOrMeta}");
    await expect.element(searchBox()).toHaveFocus();
  };
  await reopen();
  await expect.poll(rows).toHaveLength(1);
  const tokenOf = async (path: string) => {
    const key = (await diagnostics.pathKey({})) ?? panic("no key");
    pathKey.mockClear();
    return pathToken(key, "file", notePath(path));
  };
  return { vault, router, pathKey, tokenOf, reopen };
};

const switcher = () => page.getByRole("dialog", { name: "快速切換" });
const searchBox = () => switcher().getByRole("combobox");
/** Every row listed, as its name and folder. */
const rows = () =>
  Array.from(document.querySelectorAll("dialog[open] [role=option]"), (option) => [
    option.querySelector(".quick-switcher-name")?.textContent,
    option.querySelector(".quick-switcher-folder")?.textContent,
  ]);
const type = (text: string) => userEvent.fill(searchBox(), text);

describe("a path token typed in the quick switcher", () => {
  test("lists the note it stands for, which Enter opens", async () => {
    const { router, tokenOf } = await openSwitcher();
    await type(await tokenOf("工作/規劃.md"));
    await expect.poll(rows).toEqual([["規劃", "工作"]]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => addressOf(router)).toBe("/n/工作/規劃.md");
  });

  test("is found with spaces around it, or as a phone's keyboard writes its first letter", async () => {
    const { tokenOf } = await openSwitcher();
    const token = await tokenOf("工作/規劃.md");
    await type(` F${token.slice(1)} `);
    await expect.poll(rows).toEqual([["規劃", "工作"]]);
  });

  test("of another file shows its whole path, and opens nothing", async () => {
    const { router, tokenOf } = await openSwitcher();
    await type(await tokenOf(LONG));
    const name = "封面照片的最後定稿版本.png";
    await expect.poll(rows).toEqual([[name, LONG.slice(0, -name.length - 1)]]);
    for (const part of document.querySelectorAll("dialog[open] [role=option] > span")) {
      expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth);
    }
    expect(switcher().getByText("沒有相符的筆記").query()).toBeNull();

    await userEvent.keyboard("{Enter}");
    await userEvent.click(switcher().getByRole("option"), { force: true });
    await expect.element(switcher()).toBeVisible();
    expect(addressOf(router)).toBe("/n/想法.md");
  });

  test("of another file shows its whole path on a phone too", async () => {
    await showOnPhone();
    const { tokenOf } = await openSwitcher();
    await type(await tokenOf(LONG));
    await expect.poll(() => rows()[0]?.[1]).toContain(" / 再下一層也很長的目錄");
    for (const part of document.querySelectorAll("dialog[open] [role=option] > span")) {
      expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth);
    }
  });

  test("of no file here, or one since renamed, gives what any name not found does", async () => {
    const { vault, tokenOf } = await openSwitcher();
    const none = await tokenOf("不在這裡.md");
    await type(none);
    await expect.poll(rows).toEqual([[`建立〈${none}〉`, "/"]]);

    const token = await tokenOf("工作/規劃.md");
    await type(token);
    await expect.poll(rows).toEqual([["規劃", "工作"]]);
    vault.deleteOutside("工作/規劃.md");
    vault.writeOutside("工作/新規劃.md", "# 規劃\n");
    comeBack();
    await expect.poll(rows).toEqual([[`建立〈${token}〉`, "/"]]);
  });

  test("is looked for only once it is whole: other text never asks for the key", async () => {
    const { pathKey, tokenOf } = await openSwitcher();
    const token = await tokenOf("工作/規劃.md");
    await type("規劃");
    await expect.poll(rows).toContainEqual(["規劃", "工作"]);
    await type(token.slice(0, -1));
    await expect.poll(rows).toEqual([[`建立〈${token.slice(0, -1)}〉`, "/"]]);
    expect(pathKey).not.toHaveBeenCalled();
  });
});
