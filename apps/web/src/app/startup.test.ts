import { describe, expect, test } from "vitest";
import { createMemoryRecorder } from "@kushi/core/sync/diagnostics/index.ts";
import { createStartup } from "./startup.ts";

/** A start whose code ran 100 ms after the page began to load. */
const started = () => {
  let elapsed = 100;
  const recorder = createMemoryRecorder();
  const startup = createStartup(recorder, () => elapsed);
  const at = (ms: number) => {
    elapsed = ms;
    return startup;
  };
  return { at, events: recorder.events };
};

describe("starting the app", () => {
  test("is timed until the note can be typed in, the listing beside it", () => {
    const { at, events } = started();
    at(300).vaultOpened("a.md");
    at(301).noteOpening("a.md");
    at(450).noteShown(true);
    expect(events).toEqual([]);
    at(900).listed(true);
    // Only the first start of the page counts.
    at(1000).listed(true);
    at(1000).noteOpening("b.md");
    at(1100).noteShown(true);

    expect(events).toMatchObject([
      {
        _tag: "AppStarted",
        outcome: "ready",
        durationMs: 450,
        steps: { code: 100, vault: 200, list: 600, note: 150 },
      },
    ]);
  });

  test("ends with the listing when the address names no note", () => {
    const { at, events } = started();
    at(300).vaultOpened(undefined);
    at(500).listed(true);
    expect(events).toMatchObject([
      { outcome: "ready", durationMs: 500, steps: { code: 100, vault: 200, list: 200 } },
    ]);
    expect(events[0]).not.toHaveProperty("steps.note");
  });

  test("ends where the person has a vault to choose, and does not time the choice", () => {
    const { at, events } = started();
    at(300).listShown();
    at(9000).vaultOpened(undefined);
    at(9100).listed(true);
    expect(events).toMatchObject([
      { outcome: "vault-list", durationMs: 300, steps: { code: 100, vault: 200 } },
    ]);
  });

  test("tells what could not be had, and a person who did not wait", () => {
    const list = started();
    list.at(300).vaultOpened(undefined);
    list.at(400).listed(false);
    const note = started();
    note.at(300).vaultOpened("a.md");
    note.at(400).listed(true);
    note.at(500).noteShown(false);
    const left = started();
    left.at(300).vaultOpened("a.md");
    left.at(301).noteOpening("a.md");
    left.at(5000).noteOpening("b.md");
    expect([...list.events, ...note.events, ...left.events]).toMatchObject([
      { outcome: "list-failed" },
      { outcome: "note-failed" },
      { outcome: "left", durationMs: 5000 },
    ]);
  });
});
