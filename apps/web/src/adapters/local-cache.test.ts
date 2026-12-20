import { afterEach, describe, expect, test } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { type MirrorReports, NO_MIRROR_REPORTS } from "@kushi/core/sync/index.ts";
import { indexedDbCache } from "./local-cache.ts";

const databases: string[] = [];
const databaseName = () => {
  const name = `local-cache-test-${crypto.randomUUID()}`;
  databases.push(name);
  return name;
};

afterEach(async () => {
  await Promise.all(
    databases.splice(0).map(
      (name) =>
        new Promise((resolve) => {
          indexedDB.deleteDatabase(name).onsuccess = resolve;
        }),
    ),
  );
});

const REPORTS: MirrorReports = {
  reported: [{ path: "a.md", reason: "TooLarge" }],
  unsent: [
    {
      id: "r1",
      at: 1_000,
      event: {
        type: "unsynced",
        path: notePath("a.md"),
        reason: { _tag: "TooLarge", size: 33, limit: 30 },
      },
    },
  ],
};

describe("the reports a local cache keeps", () => {
  test("are read back after the page loads again", async () => {
    const name = databaseName();
    await indexedDbCache(name, "vault").writeReports(REPORTS);

    expect(await indexedDbCache(name, "vault").readReports()).toEqual(REPORTS);
    expect(await indexedDbCache(name, "another").readReports()).toEqual(NO_MIRROR_REPORTS);
  });

  test("are kept in a cache made before there were any, its changes waiting kept too", async () => {
    const name = databaseName();
    await new Promise<void>((resolve) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("listings");
        db.createObjectStore("pending").put([{ type: "createFolder", path: "甲" }], "vault");
        db.createObjectStore("notes", { keyPath: ["vault", "path"] }).createIndex(
          "byVault",
          "vault",
        );
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
    const cache = indexedDbCache(name, "vault");

    await cache.writeReports(REPORTS);

    expect(await cache.readReports()).toEqual(REPORTS);
    expect(await cache.readPending()).toEqual([{ type: "createFolder", path: "甲" }]);
  });
});
