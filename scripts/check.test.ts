import { describe, expect, test } from "vitest";
import { fastSteps, report, STEPS } from "./check.ts";

const FAST_STEPS = fastSteps({ serverTests: true });

const stepNamed = (name: string) => STEPS.find((candidate) => candidate.name === name);
const [typecheck, lint, tests] = [stepNamed("typecheck"), stepNamed("lint"), stepNamed("test")];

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
