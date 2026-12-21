// `pnpm check`: the one command that says whether a change is correct.
// Regenerates the route tree, then runs the type check, format check, lint, and tests in
// order and prints only what failed.
// The timing gates are not part of it; `pnpm test:perf` runs them.
// `pnpm check:fast` (`--fast`) skips the browser tests (the server's tests in
// workerd add about a second) and stays within a few seconds; agents run it
// when they finish a change. Run the full `pnpm check` before a PR.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnPlan } from "./command.ts";
import { runsInCi } from "./ci.ts";

/** A command `pnpm exec` runs, in `cwd` (from the repo root) when given. */
export type Step = {
  readonly name: string;
  readonly command: readonly string[];
  readonly cwd?: string;
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export const STEPS: readonly Step[] = [
  // Route files under apps/web/src/app/routes/ define the typed route tree;
  // regenerate it first so the type check never sees a stale routeTree.gen.ts.
  // tsr reads apps/web/tsr.config.json, so it runs in the app's folder.
  { name: "routes", command: ["tsr", "generate"], cwd: "apps/web" },
  { name: "typecheck", command: ["tsc", "-b", "--pretty", "false"] },
  // The PostToolUse hook formats only files an agent changes with Edit or
  // Write; a file changed from the shell, in a merge, or by hand skips it.
  // Checking the whole repo catches those (it takes well under a second).
  { name: "format", command: ["oxfmt", "--check"] },
  { name: "lint", command: ["oxlint", "--type-aware", "--format", "agent"] },
  // An exhaustive switch's default must be unreachable(...); oxlint's rule
  // cannot allow that one default, so this script filters its report.
  { name: "switch-defaults", command: ["node", "scripts/switch-defaults.ts"] },
  // The timing gates (`*.perf.test.ts`, the `perf` project) depend on how
  // busy the machine is, so they run in `pnpm test:perf` instead.
  {
    name: "test",
    command: [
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
    ],
  },
];

export const FAST_STEPS: readonly Step[] = STEPS.map((step) =>
  step.name === "test"
    ? {
        ...step,
        command: [
          "vitest",
          "run",
          "--project",
          "node",
          "--project",
          "server",
          "--reporter",
          "agent",
        ],
      }
    : step,
);

/**
 * The steps as CI runs them: the test step also gets the retried-tests
 * reporter (scripts/flaky/reporter.ts), which writes the tests that needed a
 * retry to a file for the workflow's next step. The agent report stays.
 */
export const withRetriedTestsReporter = (steps: readonly Step[]): readonly Step[] =>
  steps.map((step) =>
    step.name === "test"
      ? { ...step, command: [...step.command, "--reporter", "./scripts/flaky/reporter.ts"] }
      : step,
  );

export type StepResult = { readonly step: Step; readonly ok: boolean; readonly output: string };

const MAX_LINES_PER_STEP = 150;

const run = (step: Step): Promise<StepResult> =>
  new Promise((resolve) => {
    const [bin = "", ...args] = step.command;
    const plan = spawnPlan(process.platform, "pnpm", ["exec", bin, ...args]);
    const child = spawn(plan.command, plan.args, {
      cwd: join(ROOT, step.cwd ?? ""),
      shell: plan.shell,
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", (error) => resolve({ step, ok: false, output: String(error) }));
    child.on("close", (code) => resolve({ step, ok: code === 0, output }));
  });

const truncate = (text: string): string => {
  const lines = text.trim().split("\n");
  if (lines.length <= MAX_LINES_PER_STEP) return lines.join("\n");
  const hidden = lines.length - MAX_LINES_PER_STEP;
  return [...lines.slice(0, MAX_LINES_PER_STEP), `… ${hidden} more lines`].join("\n");
};

/** The report `pnpm check` prints: one line when everything passes, otherwise each failure's output. */
export const report = (results: readonly StepResult[], name = "pnpm check"): string => {
  const failed = results.filter((result) => !result.ok);
  if (failed.length === 0) {
    return `${name} passed (${results.map((result) => result.step.name).join(", ")})`;
  }
  const sections = failed.map(
    (result) =>
      `✗ ${result.step.name} failed (pnpm exec ${result.step.command.join(" ")})\n` +
      truncate(result.output),
  );
  const names = failed.map((result) => result.step.name).join(", ");
  return [...sections, `${name} failed: ${names}`].join("\n\n");
};

const main = async (): Promise<void> => {
  const fast = process.argv.includes("--fast");
  const results: StepResult[] = [];
  const steps = fast ? FAST_STEPS : STEPS;
  for (const step of runsInCi(process.env["CI"]) ? withRetriedTestsReporter(steps) : steps) {
    results.push(await run(step));
  }
  const ok = results.every((result) => result.ok);
  const name = fast ? "pnpm check:fast" : "pnpm check";
  (ok ? process.stdout : process.stderr).write(`${report(results, name)}\n`);
  process.exitCode = ok ? 0 : 1;
};

if (import.meta.main) await main();
