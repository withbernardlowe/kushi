// The results file: what scripts/flaky/reporter.ts writes after `pnpm check`
// ran the tests. In CI scripts/flaky/record.ts reads it in the next step;
// locally `pnpm flaky:observe` does (scripts/flaky/observe.ts). It lists only
// the tests that failed a try; a run where none did writes an empty list.
import { fileURLToPath } from "node:url";
import { isRecord } from "../../packages/core/src/lib/record/index.ts";

/** Where the reporter writes the results file: under .vitest/, which git ignores. */
export const RESULTS_FILE = fileURLToPath(
  new URL("../../.vitest/retried-tests.json", import.meta.url),
);

/**
 * Where the reporter keeps the test files running right now, one per line, for
 * `pnpm check` to name them when it stops a run that is stuck.
 */
export const RUNNING_FILE = fileURLToPath(
  new URL("../../.vitest/running-test-files.txt", import.meta.url),
);

/**
 * A test that failed its first try.
 *
 * - `outcome`: `flaky` when the retry passed, `failed` when it failed too, or
 *   when there was none: only CI retries.
 * - `fullName`: what flaky issues match on. The test file from the repo root,
 *   then the describe blocks and the test's name, joined with ` > `; never
 *   the browser, so the same test in Chromium and Firefox is one name.
 * - `project`: the Vitest project, e.g. `node` or `browser (firefox)`.
 * - `browser`: the browser it ran in, or null outside the browser projects.
 * - `errors`: the message of each error the failed tries threw.
 */
export type RetriedTest = {
  readonly outcome: "flaky" | "failed";
  readonly fullName: string;
  readonly project: string;
  readonly browser: string | null;
  readonly errors: readonly string[];
};

/**
 * The whole file. `version` changes when the shape of a test does.
 *
 * - `finishedAt`: when the run ended, as an ISO date.
 * - `load`: the machine's one-minute load average then; many flaky tests
 *   fail only on a busy machine. Null on Windows, which has none.
 */
export type ResultsFile = {
  readonly version: 1;
  readonly finishedAt: string;
  readonly load: number | null;
  readonly tests: readonly RetriedTest[];
};

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const parseTest = (value: unknown): RetriedTest | undefined => {
  if (!isRecord(value)) return undefined;
  const { outcome, fullName, project, browser, errors } = value;
  if (outcome !== "flaky" && outcome !== "failed") return undefined;
  if (typeof fullName !== "string" || typeof project !== "string") return undefined;
  if (browser !== null && typeof browser !== "string") return undefined;
  if (!isStringArray(errors)) return undefined;
  return { outcome, fullName, project, browser, errors };
};

/**
 * A results file's text, parsed, or a message saying why it is not one.
 * The file comes from an earlier command, so a bad one is an expected error.
 */
export const parseResults = (
  text: string,
):
  | { readonly ok: true; readonly file: ResultsFile }
  | { readonly ok: false; readonly reason: string } => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: `not JSON: ${String(error)}` };
  }
  if (!isRecord(json) || json["version"] !== 1 || !Array.isArray(json["tests"])) {
    return { ok: false, reason: "not a version 1 results file" };
  }
  const { finishedAt, load } = json;
  if (typeof finishedAt !== "string" || (load !== null && typeof load !== "number")) {
    return { ok: false, reason: "no finishedAt or load" };
  }
  const tests: RetriedTest[] = [];
  for (const [index, item] of json["tests"].entries()) {
    const test = parseTest(item);
    if (test === undefined) return { ok: false, reason: `tests[${index}] is not a retried test` };
    tests.push(test);
  }
  return { ok: true, file: { version: 1, finishedAt, load, tests } };
};
