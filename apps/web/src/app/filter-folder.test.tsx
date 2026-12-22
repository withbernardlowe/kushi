import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { type Vault, VaultAccessFailed } from "@kushi/core/core/vault/index.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { err } from "@kushi/core/lib/result/index.ts";
import { deleteEntry } from "./delete-testing.ts";
import { filterPathShown, renderApp, subfolderChip, textsOf, unmountApps } from "./testing.tsx";

// Other test files leave theirs behind.
beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  unmountApps();
  localStorage.clear();
});

const vaultNamed = (name: string) =>
  createMemoryVault({
    name,
    files: {
      "projects/總覽.md": "",
      "projects/搬家/清單.md": "",
      "projects/搬家/箱子/書.md": "",
      "閱讀/小說.md": "",
    },
  });

const open = (vault: Vault = vaultNamed("筆記庫")) =>
  renderApp("/", fakeVaultSource({ start: { _tag: "Ready", vault } }));

/** The path to the filter folder, once the vault is listed. */
const filterPath = () =>
  textsOf(".note-list-count").length === 0 ? "not listed" : filterPathShown().join(" › ");

/** Goes down from the whole vault through the folders of these names. */
const filterBy = async (...names: readonly string[]) => {
  for (const name of names) {
    await userEvent.click(subfolderChip(name));
  }
  await expect.poll(filterPath).toBe(["全部", ...names].join(" › "));
};

const sidebarButton = (name: string) => page.getByRole("button", { name, exact: true });
const row = (name: string) => page.getByRole("treeitem", { name, exact: true });

/** Shows the file tree, with `projects` open in it. */
const browseProjects = async () => {
  await userEvent.click(sidebarButton("瀏覽目錄…"));
  await userEvent.click(row("projects"));
  await expect.element(row("搬家")).toBeVisible();
};

const rename = async (folder: string, name: string) => {
  row(folder).element().focus();
  await userEvent.keyboard(`{F2}${name}{Enter}`);
};

/** The window gets focus back, as when switching back to Kushi from another app. */
const comeBack = () => window.dispatchEvent(new FocusEvent("focus"));

/** Deletes 搬家 and all in it outside Kushi. */
const deleteOutside = (vault: MemoryVault) => {
  vault.deleteOutside("projects/搬家/清單.md");
  vault.deleteOutside("projects/搬家/箱子/書.md");
};

describe("the filter folder (篩選目錄), the vault opened again", () => {
  test("is kept for each vault, the whole vault the first time and once chosen again", async () => {
    await open();
    await expect.poll(filterPath).toBe("全部");
    await filterBy("projects", "搬家");
    unmountApps();

    await open(vaultNamed("日記"));
    await expect.poll(filterPath).toBe("全部");
    await filterBy("閱讀");
    unmountApps();

    await open();
    await expect.poll(filterPath).toBe("全部 › projects › 搬家");
    expect(textsOf(".note-list-name")).toHaveLength(2);
    await userEvent.click(page.getByRole("button", { name: "全部", exact: true }));
    unmountApps();

    await open();
    await expect.poll(filterPath).toBe("全部");
  });

  test("falls back to the closest folder above it still there when it is gone", async () => {
    await open();
    await filterBy("projects", "搬家", "箱子");
    unmountApps();
    const vault = vaultNamed("筆記庫");
    deleteOutside(vault);
    await open(vault);
    await expect.poll(filterPath).toBe("全部 › projects");
    unmountApps();

    // Still gone the next time.
    await open(vault);
    await expect.poll(filterPath).toBe("全部 › projects");
  });

  test("is kept through a listing that lacks it for now, as of a vault not wholly downloaded", async () => {
    await open();
    await filterBy("projects", "搬家", "箱子");
    unmountApps();
    await open(createMemoryVault({ name: "筆記庫", files: { "閱讀/小說.md": "" } }));
    await expect.poll(filterPath).toBe("全部");
    unmountApps();

    await open();
    await expect.poll(filterPath).toBe("全部 › projects › 搬家 › 箱子");
  });

  test("is kept while the vault cannot be listed", async () => {
    await open();
    await filterBy("projects", "搬家");
    unmountApps();
    const failing: Vault = {
      ...vaultNamed("筆記庫"),
      listTree: async () => err(new VaultAccessFailed("not reached")),
    };
    await open(failing);
    await expect.element(page.getByText("沒辦法列出筆記。")).toBeVisible();
    unmountApps();
    await open();
    await expect.poll(filterPath).toBe("全部 › projects › 搬家");
  });

  test.each(["/projects//", "../projects", "{]", "沒有這個目錄/裡面"])(
    "stored as %j, not a folder of the vault, is the whole vault",
    async (stored) => {
      localStorage.setItem("kushi-filter-folder:筆記庫", stored);
      await open();
      await expect.poll(filterPath).toBe("全部");
      await filterBy("projects");
    },
  );

  test("without storage, still chosen, only not remembered", async () => {
    const blocked = () => {
      // oxlint-disable-next-line kushi/no-throw -- simulates blocked site data
      throw new DOMException("blocked", "SecurityError");
    };
    for (const method of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(blocked);
    }
    await open();
    await expect.poll(filterPath).toBe("全部");
    await filterBy("projects", "搬家");
    unmountApps();
    await open();
    await expect.poll(filterPath).toBe("全部");
  });
});

describe("the filter folder, folders renamed, moved and deleted in Kushi", () => {
  test("follows it, or a folder above it, renamed in the file tree", async () => {
    await open();
    await filterBy("projects", "搬家");
    await browseProjects();
    await rename("搬家", "新家");
    await expect.element(row("新家")).toBeVisible();
    await rename("projects", "專案");
    await expect.element(row("專案")).toBeVisible();
    await userEvent.click(sidebarButton("最近修改"));
    await expect.poll(filterPath).toBe("全部 › 專案 › 新家");
    expect(textsOf(".note-list-name")).toHaveLength(2);
    unmountApps();

    const renamed = createMemoryVault({ name: "筆記庫", files: { "專案/新家/清單.md": "" } });
    await open(renamed);
    await expect.poll(filterPath).toBe("全部 › 專案 › 新家");
  });

  test("follows it moved to another folder", async () => {
    await open();
    await filterBy("projects", "搬家", "箱子");
    await browseProjects();
    await userEvent.click(row("搬家"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: "搬移到…" }));
    await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("閱讀{Enter}");
    await expect.element(row("搬家")).toHaveFocus();
    await userEvent.click(sidebarButton("最近修改"));
    await expect.poll(filterPath).toBe("全部 › 閱讀 › 搬家 › 箱子");
  });

  test("follows a rename that ends while the note list shows, the vault listed meanwhile or not", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "projects/搬家/清單.md": "", "收件匣.md": "[[projects/搬家/清單]]" },
    });
    // Held after the files moved, as their links are rewritten.
    const gate = Promise.withResolvers<void>();
    const held: Vault = {
      ...vault,
      writeNote: async (...write) => {
        await gate.promise;
        return vault.writeNote(...write);
      },
    };
    await open(held);
    await filterBy("projects", "搬家");
    await browseProjects();
    await rename("搬家", "新家");
    await userEvent.click(sidebarButton("最近修改"));
    await expect.poll(() => vault.textOf("projects/新家/清單.md")).toBe("");
    comeBack();
    await expect.poll(filterPath).toBe("全部 › projects");
    gate.resolve();
    await expect.poll(filterPath).toBe("全部 › projects › 新家");
  });

  test("falls back to the folder above when it is deleted, to the whole vault when that is too", async () => {
    await open();
    await filterBy("projects", "搬家", "箱子");
    await browseProjects();
    await deleteEntry("搬家");
    await expect.element(row("搬家")).not.toBeInTheDocument();
    await userEvent.click(sidebarButton("最近修改"));
    await expect.poll(filterPath).toBe("全部 › projects");

    await userEvent.click(sidebarButton("瀏覽目錄…"));
    await deleteEntry("projects");
    await expect.element(row("projects")).not.toBeInTheDocument();
    await userEvent.click(sidebarButton("最近修改"));
    await expect.poll(filterPath).toBe("全部");
    expect(textsOf(".note-list-name")).toEqual(["小說"]);
  });

  test("shows the folder above, opened again after it was deleted", async () => {
    const vault = vaultNamed("筆記庫");
    await open(vault);
    await filterBy("projects", "搬家");
    await browseProjects();
    await deleteEntry("搬家");
    await expect.element(row("搬家")).not.toBeInTheDocument();
    unmountApps();
    localStorage.removeItem("kushi-sidebar-view:筆記庫");

    await open(vault);
    await expect.poll(filterPath).toBe("全部 › projects");
  });
});

describe("the filter folder, coming back to Kushi", () => {
  test("falls back when it was deleted, or renamed or moved, outside", async () => {
    const vault = vaultNamed("筆記庫");
    await open(vault);
    await filterBy("projects", "搬家", "箱子");
    deleteOutside(vault);
    vault.writeOutside("projects/新家/箱子/書.md", "");
    comeBack();
    await expect.poll(filterPath).toBe("全部 › projects");

    vault.deleteOutside("projects/總覽.md");
    vault.deleteOutside("projects/新家/箱子/書.md");
    comeBack();
    await expect.poll(filterPath).toBe("全部");
  });

  test("goes back to a folder put back where it was, unless another was chosen meanwhile", async () => {
    const vault = vaultNamed("筆記庫");
    await open(vault);
    await filterBy("projects", "搬家");
    deleteOutside(vault);
    comeBack();
    await expect.poll(filterPath).toBe("全部 › projects");
    vault.writeOutside("projects/搬家/清單.md", "");
    comeBack();
    await expect.poll(filterPath).toBe("全部 › projects › 搬家");

    vault.deleteOutside("projects/搬家/清單.md");
    comeBack();
    await expect.poll(filterPath).toBe("全部 › projects");
    await userEvent.click(sidebarButton("projects"));
    vault.writeOutside("projects/搬家/清單.md", "");
    comeBack();
    await expect.poll(() => textsOf(".filter-chips-subfolders button")).toEqual(["搬家"]);
    expect(filterPath()).toBe("全部 › projects");
  });

  test("stays when the vault cannot be listed", async () => {
    const vault = vaultNamed("筆記庫");
    let failed = 0;
    let fails = false;
    const failing: Vault = {
      ...vault,
      listTree: async () => {
        if (!fails) return vault.listTree();
        failed += 1;
        return err(new VaultAccessFailed("not reached"));
      },
    };
    await open(failing);
    await filterBy("projects", "搬家");
    fails = true;
    comeBack();
    await expect.poll(() => failed).toBe(1);
    // The next listing that works finds it still chosen.
    fails = false;
    vault.writeOutside("projects/搬家/新的.md", "");
    comeBack();
    await expect.poll(() => textsOf(".note-list-name")).toContain("新的");
    expect(filterPath()).toBe("全部 › projects › 搬家");
  });
});
