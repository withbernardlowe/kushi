import { describe, expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import { createMemoryRecorder, createRecorder, diagnosticId, noRecorder } from "./index.ts";

/** A clock the test moves: the time of day and the monotonic one apart. */
const manualClock = () => {
  let now = 1_000_000;
  let elapsed = 50;
  return {
    now: () => now,
    elapsed: () => elapsed,
    pass: (ms: number) => {
      now += ms;
      elapsed += ms;
    },
    /** Sets the time of day, as a user or NTP would. */
    set: (time: number) => {
      now = time;
    },
  };
};

describe("recording an event", () => {
  test("stamps it with an ID, the time, and where it comes from", () => {
    const clock = manualClock();
    const recorder = createMemoryRecorder({
      clock,
      origin: () => ({ source: "app", environment: "preview", online: false, visible: true }),
    });

    recorder.record({ _tag: "ServerRequest", route: "list", durationMs: 1 });
    recorder.record({ _tag: "ServerRequest", route: "list", durationMs: 1 });

    const [first, second] = recorder.events;
    expect(first).toMatchObject({
      at: 1_000_000,
      source: "app",
      environment: "preview",
      online: false,
      visible: true,
    });
    expect(first?.id).not.toBe(second?.id);
  });

  test("never throws, whatever fails underneath", () => {
    const recorder = createRecorder({
      clock: manualClock(),
      newId: () => diagnosticId("an-id") ?? panic("not an ID"),
      origin: () => ({ source: "app", environment: "production" }),
      write: () => panic("the store is broken"),
    });

    expect(() => {
      recorder.record({ _tag: "ServerRequest", route: "list", durationMs: 1 });
      recorder.start("ServerRequest").end({ route: "list" });
    }).not.toThrow();
  });

  test("without a recorder nothing is recorded, and an operation has no ID", () => {
    noRecorder.record({ _tag: "ServerRequest", route: "list", durationMs: 1 });
    const operation = noRecorder.start("ServerRequest");
    operation.step("authorize");
    operation.end({ route: "list" });

    expect(operation.id).toBeUndefined();
  });
});

describe("an operation", () => {
  test("ends as one event with how long it and each of its steps took", () => {
    const clock = manualClock();
    const recorder = createMemoryRecorder({ clock });
    const operation = recorder.start("ServerRequest", { vault: diagnosticId("v1") });
    clock.pass(5);
    operation.step("authorize");
    clock.pass(20);
    // The time of day moving does not change what took how long.
    clock.set(0);
    operation.step("answer");
    clock.pass(100);
    operation.step("authorize");
    clock.pass(3);
    expect(recorder.events).toEqual([]);

    operation.end({ route: "files", status: 200 });

    expect(recorder.events).toMatchObject([
      {
        _tag: "ServerRequest",
        operation: operation.id,
        vault: "v1",
        route: "files",
        status: 200,
        durationMs: 128,
        steps: { authorize: 23, answer: 100 },
      },
    ]);
  });

  test("ends once", () => {
    const recorder = createMemoryRecorder();
    const operation = recorder.start("ServerRequest");
    operation.end({ route: "files", status: 200 });
    operation.end({ route: "files", status: 500 });

    expect(recorder.events).toHaveLength(1);
  });

  test("may go on under an ID it was given, and learn its vault as it ends", () => {
    const recorder = createMemoryRecorder();
    const given = diagnosticId("the-client-s");
    const operation = recorder.start("ServerRequest", { operation: given });
    operation.end({ route: "files", vault: diagnosticId("v2") });

    expect(operation.id).toBe(given);
    expect(recorder.events).toMatchObject([{ operation: "the-client-s", vault: "v2" }]);
    // No steps were told, so none are recorded.
    expect(recorder.events[0]).not.toHaveProperty("steps");
  });
});
