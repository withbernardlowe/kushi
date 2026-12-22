// The queue of reports (回報) a remote vault in this browser sends to its
// activity log, over a memory server and a store kept in memory.
import { describe, expect, test } from "vitest";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import {
  createMemoryServerVault,
  NO_REPORT_STATE,
  ServerUnreachable,
  type ServerVault,
} from "@kushi/core/sync/index.ts";
import type { ReportEvent } from "@kushi/core/sync/protocol.ts";
import { memoryReportStore, reportQueue } from "./report-queue.ts";

const AT = new Date(2026, 11, 10, 9, 5);

const imported: ReportEvent = { type: "imported", imported: 3, notImported: 0, failed: [] };

/** The kinds of entry in `server`'s activity log, newest first. */
const logged = async (server: ServerVault): Promise<string[]> => {
  const read = await server.activity();
  if (read._tag === "Err") return panic("activity failed", read.error);
  return read.value.entries.map(({ event }) =>
    "path" in event ? `${event.type} ${event.path}` : event.type,
  );
};

/** `server`, out of reach for reports while `offline.now` is true. */
const sometimesOffline = (server: ServerVault) => {
  const offline = { now: true };
  const remote: ServerVault = {
    ...server,
    report: async (reports) =>
      offline.now ? err(new ServerUnreachable("connection refused")) : server.report(reports),
  };
  return { remote, offline };
};

describe("the report queue", () => {
  test("sends a report at once when the server can take it", async () => {
    const server = createMemoryServerVault({ files: {} });
    const store = memoryReportStore();

    await reportQueue(server, () => AT, store).report(imported);

    expect(await logged(server)).toEqual(["imported"]);
    expect((await store.update((state) => state)).unsent).toEqual([]);
  });

  test("keeps a report made offline in its store, and a queue made again sends it once back online", async () => {
    const server = createMemoryServerVault({ files: {} });
    const { remote, offline } = sometimesOffline(server);
    const store = memoryReportStore();

    await reportQueue(remote, () => AT, store).report(imported);
    const kept = (await store.update((state) => state)).unsent.map((report) => report.event);
    // As after the page loads again: a new queue over what was kept.
    offline.now = false;
    await reportQueue(remote, () => AT, store).send();

    expect(kept).toEqual([imported]);
    expect(await logged(server)).toEqual(["imported"]);
    expect((await store.update((state) => state)).unsent).toEqual([]);
  });

  test("what a change reports is sent, and the files it says are reported stay known", async () => {
    const server = createMemoryServerVault({ files: {} });
    const store = memoryReportStore();
    const path = notePath("錄影.mp4");

    await reportQueue(server, () => AT, store).update((reported) => ({
      reported: [...reported, { path, reason: "TooLarge" }],
      events: [{ type: "unsynced", path, reason: { _tag: "TooLarge", size: 300, limit: 100 } }],
    }));

    expect(await logged(server)).toEqual(["unsynced 錄影.mp4"]);
    expect(await store.update((state) => state)).toEqual({
      ...NO_REPORT_STATE,
      reported: [{ path, reason: "TooLarge" }],
    });
  });

  test("a report made while others are on their way goes too", async () => {
    const server = createMemoryServerVault({ files: {} });
    const queue = reportQueue(server, () => AT, memoryReportStore());

    await Promise.all([
      queue.report(imported),
      queue.report({ ...imported, imported: 4 }),
      queue.report({ ...imported, imported: 5 }),
    ]);

    expect(await logged(server)).toHaveLength(3);
  });

  test("a send asked for at any moment while a failed one ends sends what is kept", async () => {
    const lost: number[] = [];
    for (let steps = 0; steps < 30; steps += 1) {
      const server = createMemoryServerVault({ files: {} });
      const { remote, offline } = sometimesOffline(server);
      const queue = reportQueue(remote, () => AT, memoryReportStore());
      const reported = queue.report(imported);
      for (let step = 0; step < steps; step += 1) await Promise.resolve();

      offline.now = false;
      await Promise.all([reported, queue.send()]);

      if ((await logged(server)).length !== 1) lost.push(steps);
    }
    expect(lost).toEqual([]);
  });
});
