import { afterEach, expect, test } from "vitest";
import { indexedDbHandleMemory } from "./handle-memory.ts";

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

const recalled = async (memory: ReturnType<typeof indexedDbHandleMemory>) => {
  const recall = await memory.recall();
  return recall._tag === "Ok" ? recall.value : "failed";
};

test("nothing is remembered at first", async () => {
  expect(await recalled(indexedDbHandleMemory(DATABASE))).toBeUndefined();
});

test("a folder remembered is recalled on a later visit, only the last one", async () => {
  const first = await folderNamed("first");
  const second = await folderNamed("second");
  await indexedDbHandleMemory(DATABASE).remember(first);
  await indexedDbHandleMemory(DATABASE).remember(second);

  const later = await recalled(indexedDbHandleMemory(DATABASE));
  expect(later !== undefined && later !== "failed" && (await later.isSameEntry(second))).toBe(true);
});
