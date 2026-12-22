import { afterEach, describe, expect, test } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { type ReportState, NO_REPORT_STATE } from "@kushi/core/sync/index.ts";
import { type CachedListing, indexedDbCache, type PendingChange } from "./local-cache.ts";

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

const REPORTS: ReportState = {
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
    expect(await indexedDbCache(name, "another").readReports()).toEqual(NO_REPORT_STATE);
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

test("the file list and the changes waiting, their modification times included, are read back after the page loads again", async () => {
  const name = databaseName();
  const listing: CachedListing = {
    entries: [
      { kind: "file", path: notePath("a.md"), version: "1", hash: "h", modifiedAt: 1_000 },
      { kind: "file", path: notePath("b.md"), version: "2", hash: "h" },
    ],
    cursor: "c",
  };
  const waiting = { text: "", token: "t" };
  const pending: PendingChange[] = [
    { type: "write", path: notePath("a.md"), base: "1", modifiedAt: 2_000, ...waiting },
    { type: "create", path: notePath("c.md"), modifiedAt: 3_000, ...waiting },
    { type: "create", path: notePath("d.md"), ...waiting },
    { type: "delete", path: notePath("e.md"), base: "2" },
  ];
  const cache = indexedDbCache(name, "vault");
  await cache.writeListing(listing);
  await cache.writePending(pending);

  const again = indexedDbCache(name, "vault");
  expect(await again.readListing()).toEqual(listing);
  expect(await again.readPending()).toEqual(pending);
});
