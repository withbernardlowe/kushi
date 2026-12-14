import { describe, expect, test } from "vitest";
import { traceFileName, tracingRequested } from "./trace.ts";

describe("tracingRequested", () => {
  test("is off when KUSHI_TRACE is unset, empty or 0", () => {
    expect(tracingRequested(undefined)).toBe(false);
    expect(tracingRequested("")).toBe(false);
    expect(tracingRequested("0")).toBe(false);
  });

  test("is on for any other value", () => {
    expect(tracingRequested("1")).toBe(true);
    expect(tracingRequested("yes")).toBe(true);
  });
});

describe("traceFileName", () => {
  test("names the trace after the test file and the test", () => {
    expect(
      traceFileName(
        "/repo/src/editor/view/editor.performance.test.ts",
        "editor performance > typing at the start",
        new Set(),
      ),
    ).toBe("editor.performance.test--editor-performance-typing-at-the-start.json");
  });

  test("keeps Chinese and drops characters a file name cannot hold", () => {
    expect(traceFileName("a.test.ts", '輸入 `[[` 後打字: "a/b"?', new Set())).toBe(
      "a.test--輸入-後打字-a-b.json",
    );
  });

  test("numbers a name already taken, so a second trace in one test keeps the first", () => {
    const taken = new Set<string>();
    const first = traceFileName("a.test.ts", "typing", taken);
    const second = traceFileName("a.test.ts", "typing", taken);
    const third = traceFileName("a.test.ts", "typing", taken);
    expect([first, second, third]).toEqual([
      "a.test--typing.json",
      "a.test--typing-2.json",
      "a.test--typing-3.json",
    ]);
  });
});
