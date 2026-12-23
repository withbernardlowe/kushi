// No change to a task is lost, however its edits on both sides, the syncs
// and what goes wrong in them fall together.
import * as fc from "fast-check";
import { expect, test } from "vitest";
import { taskStorePath } from "../core/tasks/index.ts";
import { err, panic } from "../lib/result/index.ts";
import { LocalFolderFailed } from "./local-folder.ts";
import type { MemoryLocalFolder } from "./memory-local-folder.ts";
import { settleSent, syncMirror } from "./mirror.ts";
import { ServerUnreachable, type ServerVault } from "./protocol.ts";
import { receiveChanges } from "./receive-changes.ts";
import { forgetSent, noSentChanges } from "./sent-changes.ts";
import { onServer, syncedWorld, unwrap } from "./single-file-testing.ts";
import { syncFiles } from "./sync-files.ts";
import {
  changesIn,
  editHere,
  editThere,
  TASKS,
  tasksHere,
  tasksThere,
} from "./tasks-file-testing.ts";

type Edit = {
  readonly where: "here" | "there";
  readonly task: string;
  readonly title: string;
  readonly minute: number;
};
/** What may happen at any one call to the folder or the server. */
type Event =
  | { readonly type: "nothing" }
  | { readonly type: "edit"; readonly edit: Edit }
  /** The call fails, done all the same (`done`) or not. */
  | { readonly type: "fail"; readonly done: boolean };
type Step =
  | { readonly type: "edit"; readonly edit: Edit }
  | {
      readonly type: "sync";
      /** Everything, or a single file: what was changed here, or there. */
      readonly scope: "full" | "changed" | "received";
      /** One for each call the sync makes; nothing happens at those after. */
      readonly events: readonly Event[];
      /** Kushi stops before what the sync did is kept in the folder. */
      readonly crash: boolean;
    };

const edit: fc.Arbitrary<Edit> = fc.record({
  where: fc.constantFrom("here", "there"),
  task: fc.constantFrom("t-1", "t-2", "t-3"),
  title: fc.constantFrom("訂旅館", "買票", "打包"),
  minute: fc.nat({ max: 60 }),
});
const event: fc.Arbitrary<Event> = fc.oneof(
  { weight: 5, arbitrary: fc.constant({ type: "nothing" as const }) },
  { weight: 3, arbitrary: fc.record({ type: fc.constant("edit" as const), edit }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("fail" as const), done: fc.boolean() }) },
);
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ type: fc.constant("edit" as const), edit }),
  fc.record({
    type: fc.constant("sync" as const),
    scope: fc.constantFrom("full" as const, "changed" as const, "received" as const),
    events: fc.array(event, { maxLength: 14 }),
    crash: fc.boolean(),
  }),
);

test("no change is lost, no conflict copy is made, and both sides end the same", async () => {
  const seen = { failed: 0, crashed: 0, alone: 0, during: 0 };
  await fc.assert(
    fc.asyncProperty(fc.boolean(), fc.array(step, { maxLength: 10 }), async (made, steps) => {
      const world = await syncedWorld({});
      const { local, remote } = world;
      const edits: string[] = [];
      const doEdit = async ({ where, task, title, minute }: Edit) => {
        // A title of its own, so every edit is a change.
        const changeId = `c-${edits.length}`;
        edits.push(changeId);
        const change = { task, changeId, set: { title: `${title}${edits.length}` }, minute };
        await (where === "here" ? editHere(local, change) : editThere(remote, change));
      };
      if (made) await doEdit({ where: "there", task: "t-1", title: "訂旅館", minute: 0 });

      let { state } = world;
      let known = new Map(world.known);
      let sent = noSentChanges();

      /** Syncs as a Local Copy (`local-copy.ts`) does. */
      const sync = async ({ scope, events, crash }: Omit<Step & { type: "sync" }, "type">) => {
        const queue = [...events];
        let failures = 0;
        /** `call`, with the next event at it. */
        const at =
          <A extends unknown[], R>(call: (...args: A) => Promise<R>, failure: () => R) =>
          async (...args: A): Promise<R> => {
            const next = queue.shift();
            if (next?.type === "edit") {
              seen.during += 1;
              await doEdit(next.edit);
            }
            if (next?.type !== "fail") return call(...args);
            failures += 1;
            if (next.done) await call(...args);
            return failure();
          };
        const unreachable = () => err(new ServerUnreachable("connection lost"));
        const folderFailed = () => err(new LocalFolderFailed(taskStorePath, "in use"));
        const server: ServerVault = {
          ...remote,
          list: at(remote.list, unreachable),
          read: at(remote.read, unreachable),
          write: at(remote.write, unreachable),
          create: at(remote.create, unreachable),
        };
        const folder: MemoryLocalFolder = {
          ...local,
          list: at(local.list, folderFailed),
          read: at(local.read, folderFailed),
          write: at(local.write, folderFailed),
        };

        const full = async () => {
          const now = () => new Date(2026, 11, 10, 9, 5);
          const synced = await syncMirror({ local: folder, remote: server, ...state, now, sent });
          if (synced._tag === "Err" || crash) return;
          state = synced.value;
          known = new Map(synced.value.known);
          settleSent(sent, synced.value);
        };
        const single = async () => {
          const given = { local: folder, remote: server, state, known, sent };
          if (scope === "changed") {
            const synced = await syncFiles({ ...given, paths: [TASKS], deleted: new Map() });
            if (crash) return undefined;
            state = synced.state;
            forgetSent(sent, synced.settled);
            for (const file of synced.sent) known.set(file.path, file);
            return synced.rest;
          }
          const changes = unwrap(await remote.changesSince(state.cursor ?? panic("not synced")));
          const received = await receiveChanges({ ...given, changes });
          if (!crash) ({ state } = received);
          return received.rest;
        };

        const rest = scope === "full" ? undefined : await single();
        const needsFull = rest?._tag === "Err" && rest.error._tag === "NeedsFullSync";
        if (scope === "full" || (needsFull && !crash)) await full();
        else if (rest?._tag === "Ok") seen.alone += 1;
        if (failures > 0) seen.failed += 1;
        if (crash) {
          // Only what the folder keeps is known after a restart.
          seen.crashed += 1;
          known = new Map();
          sent = noSentChanges();
        }
      };

      for (const one of steps) await (one.type === "edit" ? doEdit(one.edit) : sync(one));

      const undisturbed = { scope: "full", events: [], crash: false } as const;
      await sync(undisturbed);
      const here = await tasksHere(local);
      expect(changesIn(here)).toEqual(edits.toSorted());
      expect(await tasksThere(remote)).toBe(here);
      expect(Object.keys(local.files())).toEqual(here === undefined ? [] : [taskStorePath]);
      const server = await onServer(remote);
      expect(Object.keys(server).filter((path) => path !== ".kushi")).toEqual(
        Object.keys(local.files()),
      );

      const { cursor } = unwrap(await remote.list());
      await sync(undisturbed);
      expect(await tasksHere(local)).toBe(here);
      expect(unwrap(await remote.list()).cursor).toBe(cursor);
    }),
    { numRuns: 500 },
  );
  // The runs did meet what they are for.
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(50);
});
