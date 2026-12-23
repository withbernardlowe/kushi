import { describe, expect, test } from "vitest";
import { fastSteps, limitFromEnv, report, STEPS, type StepResult } from "./check.ts";

const FAST_STEPS = fastSteps({ serverTests: true });

const stepNamed = (name: string) => STEPS.find((candidate) => candidate.name === name);
const [typecheck, format, lint, tests] = [
  stepNamed("typecheck"),
  stepNamed("format"),
  stepNamed("lint"),
  stepNamed("test"),
];

describe("pnpm check report", () => {
  test("is a single line when every step passes", () => {
    const results = STEPS.map((step) => ({ step, ok: true, output: "lots of noise" }));
    expect(report(results)).toBe(
      "pnpm check passed (routes, typecheck, format, lint, switch-defaults, test)",
    );
  });

  test("shows only the failing steps' output and names them last", () => {
    const results = [
      { step: typecheck, ok: true, output: "typecheck noise" },
      { step: lint, ok: false, output: "src/a.ts:1:1: error kushi(no-throw)\n" },
      { step: tests, ok: false, output: "FAIL src/a.test.ts" },
    ].flatMap(({ step, ...rest }) => (step === undefined ? [] : [{ step, ...rest }]));
    const text = report(results);
    expect(text).not.toContain("typecheck noise");
    expect(text).toContain(
      "✗ lint failed (pnpm exec oxlint --type-aware --format agent)\nsrc/a.ts:1:1",
    );
    expect(text).toContain("FAIL src/a.test.ts");
    expect(text.split("\n").at(-1)).toBe("pnpm check failed: lint, test");
  });

  test("says how to pass on a failing test the change did not cause, but not in CI", () => {
    const failing = (step: typeof tests) =>
      step === undefined ? [] : [{ step, ok: false, output: "FAIL" }];
    expect(report(failing(tests))).toContain("pnpm flaky:observe");
    expect(report(failing(lint))).not.toContain("pnpm flaky:observe");
    expect(report(failing(tests), "pnpm check", true)).not.toContain("pnpm flaky:observe");
  });

  test("says how to fix the formatting right below the files it lists, in CI too", () => {
    const results = [
      { step: format, ok: false, output: "src/a.ts (0ms)\n" },
      { step: lint, ok: false, output: "src/a.ts:1:1: error" },
    ].flatMap(({ step, ...rest }) => (step === undefined ? [] : [{ step, ...rest }]));
    for (const ci of [false, true]) {
      expect(report(results, "pnpm check", ci)).toContain(
        "src/a.ts (0ms)\nRun `pnpm format` to fix it, then run this check again.\n\n✗ lint failed",
      );
    }
  });

  test("does not say to format when formatting passed, or was stopped before it could tell", () => {
    const withFormat = (result: Omit<StepResult, "step">) =>
      report(
        STEPS.map((step) =>
          step === format ? { step, ...result } : { step, ok: step !== lint, output: "" },
        ),
      );
    expect(withFormat({ ok: true, output: "" })).not.toContain("pnpm format");
    const stopped = { limitMinutes: 10, running: [] };
    const text = withFormat({ ok: false, output: "", stopped });
    expect(text).toContain("✗ format failed");
    expect(text).not.toContain("pnpm format");
  });

  test("says a step was stopped at the limit, and shows where it was stuck", () => {
    const output = Array.from({ length: 400 }, (_, i) => `line ${i}`).join("\n");
    const stopped = (running: readonly string[]) =>
      report(
        STEPS.filter((step) => step === tests).map((step) => ({
          step,
          ok: false,
          output,
          stopped: { limitMinutes: 10, running },
        })),
      );
    const text = stopped(["src/a.test.ts (node)", "src/b.test.tsx (browser (chromium))"]);
    expect(text).toContain("✗ test failed (pnpm exec vitest run");
    expect(text).toContain("over 10 minutes");
    expect(text).toContain("  src/a.test.ts (node)\n  src/b.test.tsx (browser (chromium))");
    // The end of the output is what it was doing, not the beginning.
    expect(text).toContain("line 399");
    expect(text).not.toContain("line 0\n");
    // The list of failed tests it reads is only written when a run ends.
    expect(text).not.toContain("pnpm flaky:observe");
    expect(stopped([])).toContain("No test file was running");
  });

  test("truncates a very long failure", () => {
    const output = Array.from({ length: 400 }, (_, i) => `line ${i}`).join("\n");
    const text = report(STEPS.slice(0, 1).map((step) => ({ step, ok: false, output })));
    expect(text).toContain("… 250 more lines");
    expect(text).not.toContain("line 399");
  });
});

describe("route tree", () => {
  test("is regenerated before the type check, so a new route file never type-checks stale", () => {
    for (const steps of [STEPS, FAST_STEPS]) {
      expect(steps[0]).toEqual({ name: "routes", command: ["tsr", "generate"], cwd: "apps/web" });
      expect(steps[1]?.name).toBe("typecheck");
    }
  });
});

describe("pnpm check", () => {
  test("checks every file's formatting, not only the files an agent's Edit or Write touched", () => {
    for (const steps of [STEPS, FAST_STEPS]) {
      expect(steps.find((step) => step.name === "format")?.command).toEqual(["oxfmt", "--check"]);
    }
  });

  test("checks that an exhaustive switch's default is unreachable(...), which lint alone cannot", () => {
    for (const steps of [STEPS, FAST_STEPS]) {
      expect(steps.find((step) => step.name === "switch-defaults")?.command).toEqual([
        "node",
        "scripts/switch-defaults.ts",
      ]);
    }
  });

  test("runs the Node, server, and browser tests, leaving the timing gates to pnpm test:perf", () => {
    expect(tests?.command).toEqual([
      "vitest",
      "run",
      "--project",
      "node",
      "--project",
      "server",
      "--project",
      "browser",
      "--reporter",
      "agent",
      "--reporter",
      "./scripts/flaky/reporter.ts",
    ]);
  });
});

describe("pnpm check:fast", () => {
  const testCommand = (serverTests: boolean) =>
    fastSteps({ serverTests }).find((step) => step.name === "test")?.command;

  test("runs the Node tests, leaving the browser tests to pnpm check and CI", () => {
    expect(testCommand(false)).toEqual([
      "vitest",
      "run",
      "--project",
      "node",
      "--reporter",
      "agent",
      "--reporter",
      "./scripts/flaky/reporter.ts",
    ]);
  });

  test("runs the server's tests too when the change can break them", () => {
    expect(testCommand(true)).toEqual([
      "vitest",
      "run",
      "--project",
      "node",
      "--project",
      "server",
      "--reporter",
      "agent",
      "--reporter",
      "./scripts/flaky/reporter.ts",
    ]);
  });

  test("keeps every other step of pnpm check", () => {
    expect(FAST_STEPS.map((step) => step.name)).toEqual([
      "routes",
      "typecheck",
      "format",
      "lint",
      "switch-defaults",
      "test",
    ]);
  });

  test("names itself in the report", () => {
    const results = FAST_STEPS.map((step) => ({ step, ok: true, output: "" }));
    expect(report(results, "pnpm check:fast")).toBe(
      "pnpm check:fast passed (routes, typecheck, format, lint, switch-defaults, test)",
    );
  });
});

describe("the step limit", () => {
  test("is the default unless KUSHI_CHECK_LIMIT_MINUTES gives another", () => {
    expect(limitFromEnv(undefined)).toEqual({ ok: true, minutes: 10 });
    expect(limitFromEnv("")).toEqual({ ok: true, minutes: 10 });
    expect(limitFromEnv("45")).toEqual({ ok: true, minutes: 45 });
    expect(limitFromEnv("0.5")).toEqual({ ok: true, minutes: 0.5 });
  });

  test("rejects a value that is not a usable number of minutes", () => {
    for (const value of ["10m", "0", "-1", "Infinity", "99999"]) {
      expect(limitFromEnv(value)).toEqual({
        ok: false,
        reason: `KUSHI_CHECK_LIMIT_MINUTES is "${value}"; use a number of minutes above 0, up to 1440.`,
      });
    }
  });
});
