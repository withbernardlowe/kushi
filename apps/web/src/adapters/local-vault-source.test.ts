import { afterEach, describe, expect, test } from "vitest";
import { err, ok } from "@kushi/core/lib/result/index.ts";
import { type HandleMemory, inMemoryHandleMemory, MemoryFailed } from "./handle-memory.ts";
import { localVaultSource } from "./local-vault-source.ts";

afterEach(async () => {
  const root = await navigator.storage.getDirectory();
  for (const name of ["picked", "other"]) {
    await root.removeEntry(name, { recursive: true }).catch(() => undefined);
  }
});

const folderNamed = async (name: string) =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
const pickedFolder = () => folderNamed("picked");

/** A memory that already remembers `handles`, the last of them opened last. */
const memoryOf = async (...handles: FileSystemDirectoryHandle[]): Promise<HandleMemory> => {
  const memory = inMemoryHandleMemory();
  for (const handle of handles) await memory.remember(handle);
  return memory;
};

/** `folder` as the browser hands it back on a later visit, its permission in `state`. */
const withPermission = (
  folder: FileSystemDirectoryHandle,
  state: PermissionState,
  request: (descriptor: unknown) => Promise<PermissionState> = async () => state,
): FileSystemDirectoryHandle =>
  Object.assign(folder, { queryPermission: async () => state, requestPermission: request });

const vaultName = async (start: Promise<{ _tag: string; vault?: { name: string } }>) =>
  (await start).vault?.name;

/** The id the list gives the folder named `name`. */
const idOf = async (source: ReturnType<typeof localVaultSource>, name: string) =>
  (await source.list()).folders.find((folder) => folder.name === name)?.id ?? "";

test("a browser without showDirectoryPicker starts on the list, which cannot open folders", async () => {
  const start = await localVaultSource(
    { showDirectoryPicker: undefined },
    await memoryOf(),
  ).start();
  expect(start).toEqual({ _tag: "List", list: { canOpenFolders: false, folders: [] } });
});

test("a browser with showDirectoryPicker starts on an empty list", async () => {
  const source = localVaultSource({ showDirectoryPicker: pickedFolder }, await memoryOf());
  expect(await source.start()).toEqual({
    _tag: "List",
    list: { canOpenFolders: true, folders: [] },
  });
});

test("opening asks for a folder to read and write, and opens it as the vault", async () => {
  const asked: unknown[] = [];
  const source = localVaultSource(
    {
      showDirectoryPicker: async (options) => {
        asked.push(options);
        return pickedFolder();
      },
    },
    await memoryOf(),
  );
  const opened = await source.open();
  expect(asked).toEqual([{ mode: "readwrite" }]);
  expect(opened._tag === "Ok" && opened.value._tag === "Opened" && opened.value.vault.name).toBe(
    "picked",
  );
});

test("cancelling the picker is not an error", async () => {
  const source = localVaultSource(
    { showDirectoryPicker: () => Promise.reject(new DOMException("cancelled", "AbortError")) },
    await memoryOf(),
  );
  expect(await source.open()).toEqual({ _tag: "Ok", value: { _tag: "Cancelled" } });
});

test("any other failure of the picker is OpenFailed", async () => {
  const source = localVaultSource(
    { showDirectoryPicker: () => Promise.reject(new DOMException("no", "SecurityError")) },
    await memoryOf(),
  );
  const opened = await source.open();
  expect(opened._tag === "Err" && opened.error._tag).toBe("OpenFailed");
});

describe("the folders opened before", () => {
  test("every folder opened is listed, by name, in the order first opened", async () => {
    const memory = await memoryOf();
    await localVaultSource({ showDirectoryPicker: pickedFolder }, memory).open();
    await localVaultSource({ showDirectoryPicker: () => folderNamed("other") }, memory).open();
    await localVaultSource({ showDirectoryPicker: pickedFolder }, memory).open();
    const list = await localVaultSource({ showDirectoryPicker: pickedFolder }, memory).list();
    expect(list.folders.map((folder) => folder.name)).toEqual(["picked", "other"]);
  });

  test("the folder opened last is where the next visit starts", async () => {
    const memory = await memoryOf(await pickedFolder());
    await localVaultSource({ showDirectoryPicker: () => folderNamed("other") }, memory).open();
    const next = localVaultSource({ showDirectoryPicker: pickedFolder }, memory);
    expect(await vaultName(next.start())).toBe("other");
  });

  test("a folder opened from the list is where the next visit starts", async () => {
    const memory = await memoryOf(await pickedFolder(), await folderNamed("other"));
    const source = localVaultSource({ showDirectoryPicker: pickedFolder }, memory);
    const opened = await source.openFolder(await idOf(source, "picked"));
    expect(opened._tag === "Resumed" && opened.vault.name).toBe("picked");
    const next = localVaultSource({ showDirectoryPicker: pickedFolder }, memory);
    expect(await vaultName(next.start())).toBe("picked");
  });

  test("cancelling the picker keeps the folder opened last", async () => {
    const memory = await memoryOf(await pickedFolder());
    await localVaultSource(
      { showDirectoryPicker: () => Promise.reject(new DOMException("cancelled", "AbortError")) },
      memory,
    ).open();
    expect(
      await vaultName(localVaultSource({ showDirectoryPicker: pickedFolder }, memory).start()),
    ).toBe("picked");
  });

  test("still allowed, the last one starts ready without asking", async () => {
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      await memoryOf(
        withPermission(await pickedFolder(), "granted", () => Promise.reject(new Error("asked"))),
      ),
    );
    expect(await vaultName(source.start())).toBe("picked");
  });

  test("needing permission again, the start is the list, and opening the folder asks", async () => {
    const asked: unknown[] = [];
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      await memoryOf(
        withPermission(await pickedFolder(), "prompt", async (descriptor) => {
          asked.push(descriptor);
          return "granted";
        }),
      ),
    );
    const start = await source.start();
    expect(start._tag === "List" && start.list.folders.map((folder) => folder.name)).toEqual([
      "picked",
    ]);
    expect(asked).toEqual([]);
    const opened = await source.openFolder(await idOf(source, "picked"));
    expect(asked).toEqual([{ mode: "readwrite" }]);
    expect(opened._tag === "Resumed" && opened.vault.name).toBe("picked");
  });

  test("refusing the permission is Denied, and so is a browser that will not ask", async () => {
    const refused = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      await memoryOf(withPermission(await pickedFolder(), "prompt", async () => "denied")),
    );
    expect(await refused.openFolder(await idOf(refused, "picked"))).toEqual({ _tag: "Denied" });

    const unasked = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      await memoryOf(
        withPermission(await pickedFolder(), "prompt", () =>
          Promise.reject(new DOMException("no gesture", "SecurityError")),
        ),
      ),
    );
    expect(await unasked.openFolder(await idOf(unasked, "picked"))).toEqual({ _tag: "Denied" });
  });

  test("a folder deleted since starts on the list, and opening it is Gone and forgets it", async () => {
    const memory = await memoryOf(await pickedFolder());
    await (await navigator.storage.getDirectory()).removeEntry("picked", { recursive: true });
    const source = localVaultSource({ showDirectoryPicker: pickedFolder }, memory);
    expect((await source.start())._tag).toBe("List");
    expect(await source.openFolder(await idOf(source, "picked"))).toEqual({ _tag: "Gone" });
    expect((await source.list()).folders).toEqual([]);
  });

  test("a memory that fails to recall starts on an empty list", async () => {
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      {
        recall: async () => err(new MemoryFailed(new Error("blocked"))),
        remember: async () => ok(""),
        forget: async () => ok(undefined),
      },
    );
    expect(await source.start()).toEqual({
      _tag: "List",
      list: { canOpenFolders: true, folders: [] },
    });
  });

  test("a memory that fails to remember still opens the folder", async () => {
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      {
        recall: async () => ok({ folders: [], last: undefined }),
        remember: async () => err(new MemoryFailed(new Error("full"))),
        forget: async () => ok(undefined),
      },
    );
    const opened = await source.open();
    expect(opened._tag === "Ok" && opened.value._tag).toBe("Opened");
  });
});
