// `pnpm check`: the one command that says whether a change is correct.
// Regenerates the route tree, then runs the type check, lint, and tests in
// order and prints only what failed.
// The timing gates are not part of it; `pnpm test:perf` runs them.
// `pnpm check:fast` (`--fast`) skips the browser tests; the Stop hook runs it
// and stays within a few seconds. Run the full `pnpm check` before a PR.
import { spawn } from "node:child_process";
import { spawnPlan } from "./command.ts";

export type Step = { readonly name: string; readonly command: readonly string[] };

export const STEPS: readonly Step[] = [
  // Route files under src/app/routes/ define the typed route tree; regenerate it
  // first so the type check never sees a stale src/app/routeTree.gen.ts.
  { name: "routes", command: ["tsr", "generate"] },
  { name: "typecheck", command: ["tsc", "-b", "--pretty", "false"] },
  { name: "lint", command: ["oxlint", "--type-aware", "--format", "agent"] },
  // The timing gates (`*.perf.test.ts`, the `perf` project) depend on how
  // busy the machine is, so they run in `pnpm test:perf` instead.
  {
    name: "test",
    command: ["vitest", "run", "--project", "node", "--project", "browser", "--reporter", "agent"],
  },
];

export const FAST_STEPS: readonly Step[] = STEPS.map((step) =>
  step.name === "test"
    ? { ...step, command: ["vitest", "run", "--project", "node", "--reporter", "agent"] }
    : step,
);

export type StepResult = { readonly step: Step; readonly ok: boolean; readonly output: string };

const MAX_LINES_PER_STEP = 150;

const run = (step: Step): Promise<StepResult> =>
  new Promise((resolve) => {
    const [bin = "", ...args] = step.command;
    const plan = spawnPlan(process.platform, "pnpm", ["exec", bin, ...args]);
    const child = spawn(plan.command, plan.args, {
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
  for (const step of fast ? FAST_STEPS : STEPS) results.push(await run(step));
  const ok = results.every((result) => result.ok);
  const name = fast ? "pnpm check:fast" : "pnpm check";
  (ok ? process.stdout : process.stderr).write(`${report(results, name)}\n`);
  process.exitCode = ok ? 0 : 1;
};

if (import.meta.main) await main();
