import { afterEach, expect, test } from "vitest";
import { type HandleMemory, inMemoryHandleMemory, indexedDbHandleMemory } from "./handle-memory.ts";

const DATABASE = "kushi-handle-memory-test";

afterEach(async () => {
  const root = await navigator.storage.getDirectory();
  for (const name of ["first", "second"]) {
    await root.removeEntry(name, { recursive: true }).catch(() => undefined);
  }
  await new Promise((resolve) => {
    indexedDB.deleteDatabase(DATABASE).onsuccess = resolve;
  });
});

const folderNamed = async (name: string) =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });

const recalled = async (memory: HandleMemory) => {
  const recall = await memory.recall();
  return recall._tag === "Ok" ? recall.value : "failed";
};

/** The names of the folders remembered, and the name of the one opened last. */
const namesIn = async (memory: HandleMemory) => {
  const remembered = await recalled(memory);
  if (remembered === "failed") return "failed";
  return {
    folders: remembered.folders.map((folder) => folder.handle.name),
    last: remembered.folders.find((folder) => folder.id === remembered.last)?.handle.name,
  };
};

const memories: readonly (readonly [string, () => HandleMemory])[] = [
  ["in IndexedDB", () => indexedDbHandleMemory(DATABASE)],
  ["in memory", () => inMemoryHandleMemory()],
];

test.each(memories)("%s, nothing is remembered at first", async (_, memoryOf) => {
  expect(await namesIn(memoryOf())).toEqual({ folders: [], last: undefined });
});

test("in IndexedDB, every folder remembered is recalled on a later visit, with the last one", async () => {
  await indexedDbHandleMemory(DATABASE).remember(await folderNamed("first"));
  await indexedDbHandleMemory(DATABASE).remember(await folderNamed("second"));
  expect(await namesIn(indexedDbHandleMemory(DATABASE))).toEqual({
    folders: ["first", "second"],
    last: "second",
  });
});

test.each(memories)(
  "%s, the same folder remembered again keeps its place and its id, and is the last one",
  async (_, memoryOf) => {
    const memory = memoryOf();
    const first = await memory.remember(await folderNamed("first"));
    await memory.remember(await folderNamed("second"));
    const again = await memory.remember(await folderNamed("first"));
    expect(again).toEqual(first);
    expect(await namesIn(memory)).toEqual({ folders: ["first", "second"], last: "first" });
  },
);

test.each(memories)("%s, a folder forgotten is no longer recalled", async (_, memoryOf) => {
  const memory = memoryOf();
  const first = await memory.remember(await folderNamed("first"));
  await memory.remember(await folderNamed("second"));
  if (first._tag === "Ok") await memory.forget(first.value);
  expect(await namesIn(memory)).toEqual({ folders: ["second"], last: "second" });
});

test("the one folder an older Kushi remembered is recalled as the last one", async () => {
  const folder = await folderNamed("first");
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("vault");
    request.onsuccess = () => {
      const transaction = request.result.transaction("vault", "readwrite");
      transaction.objectStore("vault").put(folder, "last");
      transaction.oncomplete = () => {
        request.result.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
  });
  const memory = indexedDbHandleMemory(DATABASE);
  expect(await namesIn(memory)).toEqual({ folders: ["first"], last: "first" });
  await memory.remember(await folderNamed("second"));
  expect(await namesIn(memory)).toEqual({ folders: ["first", "second"], last: "second" });
});
