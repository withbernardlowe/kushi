import { describe, expect, test } from "vitest";
import { FileNotFound } from "../../core/vault/index.ts";
import { notePath } from "../../core/vault/vault-contract.ts";
import { panic } from "../../lib/result/index.ts";
import {
  createMemoryRecorder,
  diagnosticId,
  errorTagOf,
  fileAt,
  hasPaths,
  parseDiagnosticEvent,
  parsePathKey,
  parseSentEvents,
  type PathKey,
  pathToken,
  sentEvent,
  stackFrame,
} from "./index.ts";

const KEY: PathKey = parsePathKey("5a".repeat(32)) ?? panic("not a key");
const path = notePath("獨特的目錄/獨特的筆記.md");

const recorded = () => {
  const recorder = createMemoryRecorder();
  recorder.record({
    _tag: "ServerRequest",
    route: "files",
    method: "GET",
    status: 200,
    durationMs: 12,
    vault: diagnosticId("vault-1"),
    path: fileAt(path, 345),
  });
  return recorder.events[0] ?? panic("nothing was recorded");
};

describe("what an event may hold", () => {
  test("a path or any other text in a plain field does not compile", () => {
    const recorder = createMemoryRecorder();
    const text: string = "a text";

    // @ts-expect-error -- a path is not one of the routes
    recorder.record({ _tag: "ServerRequest", route: path, durationMs: 1 });
    // @ts-expect-error -- neither is any text
    recorder.record({ _tag: "ServerRequest", route: text, durationMs: 1 });
    // @ts-expect-error -- a number is not a text
    recorder.record({ _tag: "ServerRequest", route: "files", durationMs: text });
    // @ts-expect-error -- an ID is parsed first
    recorder.record({ _tag: "ServerRequest", route: "files", durationMs: 1, vault: text });
    // @ts-expect-error -- a path goes in as `fileAt` or `folderAt`
    recorder.record({ _tag: "ServerRequest", route: "files", durationMs: 1, path });
    // @ts-expect-error -- there is no such field
    recorder.record({ _tag: "ServerRequest", route: "files", durationMs: 1, url: text });
    // @ts-expect-error -- there is no such kind
    recorder.record({ _tag: "Note", text });

    // What got past the types is left out all the same.
    expect(JSON.stringify(recorder.events)).not.toContain(text);
    expect(JSON.stringify(recorder.events)).not.toContain(path);
  });

  test("an expected error goes in as its tag, not as any text", () => {
    const text: string = "a text";

    expect(errorTagOf(new FileNotFound(path))).toBe("FileNotFound");
    // @ts-expect-error -- a `_tag` that may be any text is not an error's
    expect(errorTagOf({ _tag: text })).toBeUndefined();
  });

  test("a stack frame is a place in a file of code, without where that file is", () => {
    expect(stackFrame("https://kushi.test/assets/index-B1x_2.js?v=1", 3, 14)).toEqual({
      source: "index-B1x_2.js",
      line: 3,
      column: 14,
    });
    expect(stackFrame("/home/someone/kushi/cli.mjs", 1, 2)?.source).toBe("cli.mjs");
    expect(stackFrame(path, 1, 2)).toBeUndefined();
  });

  test("an ID is a short word of letters, digits, - and _", () => {
    expect(diagnosticId("4b0c9a7e-9a0e-4a7e-8f57-0b1f3f0d9a11")).toBeDefined();
    expect(diagnosticId(path)).toBeUndefined();
    expect(diagnosticId("a b")).toBeUndefined();
    expect(diagnosticId("a".repeat(65))).toBeUndefined();
    expect(diagnosticId(null)).toBeUndefined();
  });
});

describe("an event leaving the device", () => {
  test("has a token in place of each path, with the extension and the size", () => {
    const event = recorded();
    expect(hasPaths(event)).toBe(true);

    const sent = sentEvent(event, KEY);

    expect(sent).toMatchObject({
      _tag: "ServerRequest",
      vault: "vault-1",
      status: 200,
      path: { token: pathToken(KEY, "file", path), extension: "md", size: 345 },
    });
    expect(JSON.stringify(sent)).not.toContain("獨特");
  });

  test("has no path at all without the vault's key", () => {
    const sent = sentEvent(recorded(), undefined);

    expect(sent).not.toHaveProperty("path");
    expect(hasPaths(recorded())).toBe(true);
    expect(sent).toHaveProperty("status", 200);
  });
});

describe("reading events back", () => {
  test("a kept event reads as it was recorded", () => {
    const event = recorded();
    const kept: unknown = JSON.parse(JSON.stringify(event));

    expect(parseDiagnosticEvent(kept)).toEqual(event);
  });

  test("a sent event reads as it was sent", () => {
    const sent = sentEvent(recorded(), KEY);

    expect(parseSentEvents([JSON.parse(JSON.stringify(sent))])).toEqual([sent]);
  });

  test("kinds and fields it does not know are left out, and the rest of the batch stays", () => {
    const sent = sentEvent(recorded(), KEY);

    expect(
      parseSentEvents([
        { ...sent, _tag: "FromTheFuture" },
        { ...sent, _tag: "constructor" },
        "not an event",
        { ...sent, id: undefined },
        { ...sent, note: "獨特的內容", status: "獨特", steps: { authorize: 1, dream: 2 } },
      ]),
    ).toEqual([
      // `status` is not a number here, so it is left out too.
      {
        ...Object.fromEntries(Object.entries(sent).filter(([name]) => name !== "status")),
        steps: { authorize: 1 },
      },
    ]);
  });

  test("a path that was not turned into a token does not pass as sent", () => {
    const [read] = parseSentEvents([JSON.parse(JSON.stringify(recorded()))]);

    expect(read).toBeDefined();
    expect(read).not.toHaveProperty("path");
  });
});
