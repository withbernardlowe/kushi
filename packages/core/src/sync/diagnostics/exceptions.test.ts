import { describe, expect, test } from "vitest";
import { createManualClock } from "../../core/saving/manual-clock.ts";
import { panic } from "../../lib/result/index.ts";
import { createExceptionLog, exceptionNameOf, framesOf } from "./exceptions.ts";
import { createMemoryRecorder } from "./memory-recorder.ts";

const V8 = `TypeError: x is not a function
    at openNote (https://kushi.test/assets/index-B1x2.js:12:345)
    at async Promise.all (index 0)
    at https://kushi.test/assets/chunk-9.js?v=2:3:4`;
const FIREFOX = `openNote@https://kushi.test/assets/index-B1x2.js:12:345
async*@https://kushi.test/assets/chunk-9.js?v=2:3:4
`;
const FRAMES = [
  { source: "index-B1x2.js", line: 12, column: 345 },
  { source: "chunk-9.js", line: 3, column: 4 },
];

/** An exception with this `message` and `stack`, as a browser would make it. */
const thrown = (message: string, stack: string): Error =>
  Object.assign(new TypeError(message), { stack });

describe("where an exception was thrown", () => {
  test("is read from the stacks of each browser", () => {
    expect(framesOf(thrown("x is not a function", V8))).toEqual(FRAMES);
    expect(framesOf(thrown("x is not a function", FIREFOX))).toEqual(FRAMES);
  });

  test("never takes a message that looks like a place in the code for one", () => {
    const message =
      "Could not read\n    at diary (https://a.test/travel-plans.js:1:2)\nx@plans.js:3:4";
    const stack = `TypeError: ${message}\n${V8.split("\n").slice(1).join("\n")}`;
    expect(framesOf(thrown(message, stack))).toEqual(FRAMES);
    // Even where the message changed after the stack was taken.
    expect(framesOf(thrown("another", stack))).toEqual(FRAMES);
  });

  test("is nowhere for what has no stack", () => {
    expect(framesOf("旅行/京都.md")).toEqual([]);
    expect(framesOf(undefined)).toEqual([]);
  });
});

describe("the name of an exception", () => {
  test("is told when it is a known one, and never as text of its own", () => {
    expect(exceptionNameOf(new TypeError("旅行"))).toBe("TypeError");
    expect(exceptionNameOf(Object.assign(new Error("旅行"), { name: "京都" }))).toBe("other");
    expect(exceptionNameOf("旅行/京都.md")).toBe("not-an-error");
    expect(exceptionNameOf({ name: "TypeError" })).toBe("not-an-error");
  });

  test("tells a defect of Kushi's own", () => {
    const caught = new Promise((_resolve) => panic("a bug")).catch((error: unknown) =>
      exceptionNameOf(error),
    );
    return expect(caught).resolves.toBe("Panic");
  });
});

describe("an exception nothing caught", () => {
  const setUp = () => {
    const clock = createManualClock();
    const recorder = createMemoryRecorder();
    return { clock, recorder, log: createExceptionLog({ recorder, after: clock.after }) };
  };

  test("is recorded at once, by its name and places alone", () => {
    const { recorder, log } = setUp();
    log.caught(thrown("旅行/京都.md", V8), "error");
    expect(recorder.events).toMatchObject([
      { _tag: "UncaughtException", from: "error", name: "TypeError", stack: FRAMES, times: 1 },
    ]);
    expect(JSON.stringify(recorder.events)).not.toContain("京都");
  });

  test("again within a minute only counts, once for all of them", () => {
    const { clock, recorder, log } = setUp();
    for (let count = 0; count < 500; count += 1) log.caught(thrown("同一個", V8), "react");
    log.caught(thrown("別的", V8.replace("12:345", "99:1")), "react");
    expect(
      recorder.events.map((event) => event._tag === "UncaughtException" && event.times),
    ).toEqual([1, 1]);

    clock.advance(60_000);
    expect(recorder.events).toHaveLength(3);
    expect(recorder.events[2]).toMatchObject({ name: "TypeError", stack: FRAMES, times: 499 });

    clock.advance(120_000);
    log.caught(thrown("同一個", V8), "react");
    expect(recorder.events[3]).toMatchObject({ times: 1 });
  });

  test("has its count recorded early when asked, as before the page goes away", () => {
    const { clock, recorder, log } = setUp();
    log.caught(thrown("同一個", V8), "error");
    log.caught(thrown("同一個", V8), "error");
    log.flush();
    expect(recorder.events[1]).toMatchObject({ times: 1 });
    clock.advance(60_000);
    expect(recorder.events).toHaveLength(2);
  });
});
