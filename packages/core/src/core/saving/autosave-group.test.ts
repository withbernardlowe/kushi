import { describe, expect, test } from "vitest";
import { createAutosave } from "./autosave.ts";
import { createAutosaveGroup } from "./autosave-group.ts";
import { createManualClock } from "./manual-clock.ts";

const note = () => {
  const written: string[] = [];
  let text = "";
  const autosave = createAutosave({
    clock: createManualClock(),
    write: async () => {
      written.push(text);
      return true;
    },
  });
  return {
    autosave,
    type: (next: string) => {
      text = next;
      autosave.changed();
    },
    written,
  };
};

test("flushing the group writes every note it holds at once", async () => {
  const group = createAutosaveGroup();
  const a = note();
  const b = note();
  group.track(a.autosave);
  group.track(b.autosave);
  a.type("甲");
  b.type("乙");
  expect(group.pending()).toBe(true);
  await group.flush();
  expect([a.written, b.written]).toEqual([["甲"], ["乙"]]);
  expect(group.pending()).toBe(false);
});

describe("a closed note", () => {
  /** A note whose writes fail until `failing` is set false. */
  const failingNote = () => {
    const state = { failing: true };
    const written: string[] = [];
    let text = "";
    const autosave = createAutosave({
      clock: createManualClock(),
      write: async () => {
        if (state.failing) return false;
        written.push(text);
        return true;
      },
    });
    const type = (next: string) => {
      text = next;
      autosave.changed();
    };
    return { autosave, state, type, written };
  };

  test("is written and leaves the group when it closes", async () => {
    const group = createAutosaveGroup();
    const a = note();
    const tracked = group.track(a.autosave);
    a.type("甲");
    await tracked.close();
    expect(a.written).toEqual(["甲"]);
    a.type("乙");
    await group.flush();
    expect(a.written).toEqual(["甲"]);
  });

  test("whose write failed stays until a retry writes it, then leaves", async () => {
    const group = createAutosaveGroup();
    const a = failingNote();
    const tracked = group.track(a.autosave);
    a.type("甲");
    await tracked.close();
    expect(group.pending()).toBe(true);
    a.state.failing = false;
    await tracked.flush();
    expect(a.written).toEqual(["甲"]);
    a.type("乙");
    expect(group.pending()).toBe(false);
  });

  test("whose write failed leaves once a flush of the group writes it", async () => {
    const group = createAutosaveGroup();
    const a = failingNote();
    const tracked = group.track(a.autosave);
    a.type("甲");
    await tracked.close();
    a.state.failing = false;
    await group.flush();
    expect(a.written).toEqual(["甲"]);
    a.type("乙");
    expect(group.pending()).toBe(false);
  });

  test("an open note stays after its flush", async () => {
    const group = createAutosaveGroup();
    const a = note();
    const tracked = group.track(a.autosave);
    a.type("甲");
    await tracked.flush();
    a.type("乙");
    expect(group.pending()).toBe(true);
  });

  test("leaves the group at once when its changes are dropped, written or not", async () => {
    const group = createAutosaveGroup();
    const a = failingNote();
    const tracked = group.track(a.autosave);
    a.type("甲");
    await tracked.close();
    tracked.drop();
    expect(group.pending()).toBe(false);
    a.state.failing = false;
    await group.flush();
    expect(a.written).toEqual([]);
  });
});
