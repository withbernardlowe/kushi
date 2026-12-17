import { afterEach, describe, expect, test } from "vitest";
import { err, ok } from "@kushi/core/lib/result/index.ts";
import { type HandleMemory, MemoryFailed } from "./handle-memory.ts";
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

/** Remembers in a variable, as IndexedDB would across visits. */
const memoryOf = (initial?: FileSystemDirectoryHandle): HandleMemory => {
  let handle = initial;
  return {
    recall: async () => ok(handle),
    remember: async (next) => {
      handle = next;
      return ok(undefined);
    },
  };
};

/** `folder` as the browser hands it back on a later visit, its permission in `state`. */
const withPermission = (
  folder: FileSystemDirectoryHandle,
  state: PermissionState,
  request: (descriptor: unknown) => Promise<PermissionState> = async () => state,
): FileSystemDirectoryHandle =>
  Object.assign(folder, { queryPermission: async () => state, requestPermission: request });

test("a browser without showDirectoryPicker cannot open a folder", async () => {
  expect(
    (await localVaultSource({ showDirectoryPicker: undefined }, memoryOf()).start())._tag,
  ).toBe("Unsupported");
});

test("a browser with showDirectoryPicker starts with no vault open", async () => {
  const source = localVaultSource({ showDirectoryPicker: pickedFolder }, memoryOf());
  expect((await source.start())._tag).toBe("NoVault");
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
    memoryOf(),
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
    memoryOf(),
  );
  expect(await source.open()).toEqual({ _tag: "Ok", value: { _tag: "Cancelled" } });
});

test("any other failure of the picker is OpenFailed", async () => {
  const source = localVaultSource(
    { showDirectoryPicker: () => Promise.reject(new DOMException("no", "SecurityError")) },
    memoryOf(),
  );
  const opened = await source.open();
  expect(opened._tag === "Err" && opened.error._tag).toBe("OpenFailed");
});

describe("the vault opened last time", () => {
  const vaultName = async (start: Promise<{ _tag: string; vault?: { name: string } }>) => {
    const answer = await start;
    return answer.vault?.name;
  };

  test("a folder opened is remembered, and the next visit starts in it", async () => {
    const memory = memoryOf();
    await localVaultSource({ showDirectoryPicker: pickedFolder }, memory).open();
    const next = localVaultSource({ showDirectoryPicker: pickedFolder }, memory);
    expect(await vaultName(next.start())).toBe("picked");
  });

  test("opening another folder remembers it instead", async () => {
    const memory = memoryOf(await pickedFolder());
    await localVaultSource({ showDirectoryPicker: () => folderNamed("other") }, memory).open();
    const next = localVaultSource({ showDirectoryPicker: pickedFolder }, memory);
    expect(await vaultName(next.start())).toBe("other");
  });

  test("cancelling the picker keeps the folder remembered", async () => {
    const memory = memoryOf(await pickedFolder());
    await localVaultSource(
      { showDirectoryPicker: () => Promise.reject(new DOMException("cancelled", "AbortError")) },
      memory,
    ).open();
    expect(
      await vaultName(localVaultSource({ showDirectoryPicker: pickedFolder }, memory).start()),
    ).toBe("picked");
  });

  test("still allowed, it starts ready without asking", async () => {
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      memoryOf(
        withPermission(await pickedFolder(), "granted", () => Promise.reject(new Error("asked"))),
      ),
    );
    expect(await vaultName(source.start())).toBe("picked");
  });

  test("needing permission again, it says so by name, and asks only when resumed", async () => {
    const asked: unknown[] = [];
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      memoryOf(
        withPermission(await pickedFolder(), "prompt", async (descriptor) => {
          asked.push(descriptor);
          return "granted";
        }),
      ),
    );
    expect(await source.start()).toEqual({ _tag: "NeedsPermission", name: "picked" });
    expect(asked).toEqual([]);
    const resumed = await source.resume();
    expect(asked).toEqual([{ mode: "readwrite" }]);
    expect(resumed._tag === "Resumed" && resumed.vault.name).toBe("picked");
  });

  test("refusing the permission is Denied, and so is a browser that will not ask", async () => {
    const refused = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      memoryOf(withPermission(await pickedFolder(), "prompt", async () => "denied")),
    );
    await refused.start();
    expect(await refused.resume()).toEqual({ _tag: "Denied" });

    const unasked = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      memoryOf(
        withPermission(await pickedFolder(), "prompt", () =>
          Promise.reject(new DOMException("no gesture", "SecurityError")),
        ),
      ),
    );
    await unasked.start();
    expect(await unasked.resume()).toEqual({ _tag: "Denied" });
  });

  test("a folder deleted since is as if none was opened", async () => {
    const memory = memoryOf(await pickedFolder());
    await (await navigator.storage.getDirectory()).removeEntry("picked", { recursive: true });
    expect(await localVaultSource({ showDirectoryPicker: pickedFolder }, memory).start()).toEqual({
      _tag: "NoVault",
    });
  });

  test("a folder deleted before permission is given again is Gone", async () => {
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      memoryOf(withPermission(await pickedFolder(), "prompt", async () => "granted")),
    );
    await source.start();
    await (await navigator.storage.getDirectory()).removeEntry("picked", { recursive: true });
    expect(await source.resume()).toEqual({ _tag: "Gone" });
  });

  test("a memory that fails to recall starts with no vault", async () => {
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      {
        recall: async () => err(new MemoryFailed(new Error("blocked"))),
        remember: async () => ok(undefined),
      },
    );
    expect(await source.start()).toEqual({ _tag: "NoVault" });
  });

  test("a memory that fails to remember still opens the folder", async () => {
    const source = localVaultSource(
      { showDirectoryPicker: pickedFolder },
      {
        recall: async () => ok(undefined),
        remember: async () => err(new MemoryFailed(new Error("full"))),
      },
    );
    const opened = await source.open();
    expect(opened._tag === "Ok" && opened.value._tag).toBe("Opened");
  });
});
