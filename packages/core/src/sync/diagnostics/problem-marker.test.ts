import { describe, expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import {
  bytesOf,
  createMemoryEventBuffer,
  createMemoryRecorder,
  type DiagnosticEvent,
  MARKER_WORDS_MOST,
  markerCodeOf,
  parseDiagnosticEvent,
  parseMarkerCode,
  parseSentEvent,
  personsWords,
  sentEvent,
} from "./index.ts";

const CODE = parseMarkerCode("K7M-3QX") ?? panic("a marker's code");

describe("a marker's code", () => {
  test("is short, and has no character taken for another", () => {
    const seen = new Set<string>();
    for (let byte = 0; byte < 256; byte += 1) {
      const code = markerCodeOf([byte, byte, byte, byte, byte, byte]) ?? panic("a marker's code");
      expect(code).toMatch(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/);
      expect(parseMarkerCode(code)).toBe(code);
      for (const character of code) seen.add(character);
    }
    expect([...seen].join("")).not.toMatch(/[01OIL25SZ]/);
    expect(seen.size).toBeGreaterThan(20);
  });

  test("is read however it was typed, and nothing else is", () => {
    expect(parseMarkerCode("k7m3qx")).toBe("K7M-3QX");
    expect(parseMarkerCode(" K7M 3QX ")).toBe("K7M-3QX");
    for (const other of ["K7M-3Q", "K7M-3QXX", "K0M-3QX", "something", "", 7]) {
      expect(parseMarkerCode(other)).toBeUndefined();
    }
  });
});

describe("a problem marker (問題標記)", () => {
  test("leaves the device with the person's words as they wrote them", () => {
    const recorder = createMemoryRecorder();
    recorder.record({ _tag: "ProblemMarker", code: CODE, words: personsWords("剛剛同步很慢") });
    const event = recorder.events[0] ?? panic("nothing was recorded");
    const sent: unknown = JSON.parse(JSON.stringify(sentEvent(event, undefined)));
    expect(parseSentEvent(sent)).toMatchObject({
      _tag: "ProblemMarker",
      code: "K7M-3QX",
      words: "剛剛同步很慢",
    });
  });

  test("may go without words, and holds only so many", () => {
    expect(personsWords("  \n ")).toBeUndefined();
    expect(personsWords("字".repeat(MARKER_WORDS_MOST + 9))).toHaveLength(MARKER_WORDS_MOST);
  });

  test("is the only place for them: any other text does not compile", () => {
    const text: string = "a text";
    const recorder = createMemoryRecorder();
    // @ts-expect-error -- only what the person wrote about the problem
    recorder.record({ _tag: "ProblemMarker", code: CODE, words: text });
    // @ts-expect-error -- a code is parsed first
    recorder.record({ _tag: "ProblemMarker", code: text });
    expect(recorder.events[1]).not.toHaveProperty("code");
  });
});

test("a full buffer lets markers go last, the oldest of them first", async () => {
  const at = (time: number, fields: Record<string, unknown>): DiagnosticEvent =>
    parseDiagnosticEvent({
      id: `e${time}`,
      at: time,
      source: "app",
      environment: "development",
      ...fields,
    }) ?? panic("an event");
  const marker = (time: number) => at(time, { _tag: "ProblemMarker", code: CODE });
  const other = (time: number) =>
    at(time, { _tag: "ClientRequest", route: "files", durationMs: 1 });
  const buffer = createMemoryEventBuffer({ now: () => 100, bytes: bytesOf(other(10)) * 4 });
  const keep = (event: DiagnosticEvent) => buffer.add([{ event, server: undefined }]);
  const left = () => buffer.all().map(({ event }) => event.id);

  await keep(marker(10));
  for (let time = 11; time < 20; time += 1) await keep(other(time));
  expect(left()).toContain("e10");
  expect(left()).toContain("e19");
  expect(left()).not.toContain("e11");

  for (let time = 20; time < 30; time += 1) await keep(marker(time));
  expect(left()).not.toContain("e10");
  expect(left().at(-1)).toBe("e29");
});
