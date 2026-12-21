// The CI step after the tests (.github/workflows/check.yml): reads the tests
// that needed a retry (scripts/flaky/reporter.ts wrote them), decides what to
// do about them (scripts/flaky/decide.ts), and writes the job summary.
// It only warns when something goes wrong: recording a flaky test must never
// turn the job red itself.
import { appendFile, readFile } from "node:fs/promises";
import { decide, type RunInfo } from "./decide.ts";
import { parseResults, RESULTS_FILE } from "./results.ts";

const env = (name: string): string | undefined => {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
};

/** The run, from the variables GitHub Actions sets and the workflow passes. */
const runInfo = (): RunInfo => ({
  url: `${env("GITHUB_SERVER_URL") ?? "https://github.com"}/${env("GITHUB_REPOSITORY") ?? ""}/actions/runs/${env("GITHUB_RUN_ID") ?? ""}`,
  // A PR's branch; on a push, the branch pushed to.
  branch: env("GITHUB_HEAD_REF") ?? env("GITHUB_REF_NAME") ?? "",
  // The workflow passes a PR's head: GITHUB_SHA is GitHub's merge commit.
  commit: env("KUSHI_COMMIT_SHA") ?? env("GITHUB_SHA") ?? "",
  browser: env("KUSHI_TEST_BROWSER") ?? "chromium",
  screenshots: env("KUSHI_SCREENSHOTS_URL") ?? null,
  now: new Date(),
});

const warn = (message: string): void => {
  process.stdout.write(`::warning title=Flaky tests::${message}\n`);
};

const main = async (): Promise<void> => {
  let text: string;
  try {
    text = await readFile(RESULTS_FILE, "utf8");
  } catch {
    // The tests never ran to the end (an earlier step failed): nothing to record.
    process.stdout.write(
      `No ${RESULTS_FILE}; the tests did not finish, so there is nothing to record.\n`,
    );
    return;
  }
  const parsed = parseResults(text);
  if (!parsed.ok) {
    warn(`${RESULTS_FILE} is unreadable: ${parsed.reason}`);
    return;
  }
  const { summary } = decide({ tests: parsed.tests, run: runInfo(), issues: [] });
  if (summary === "") return;
  const summaryFile = env("GITHUB_STEP_SUMMARY");
  if (summaryFile === undefined) process.stdout.write(summary);
  else await appendFile(summaryFile, summary);
};

if (import.meta.main) {
  await main().catch((error: unknown) => {
    warn(`Listing the flaky tests failed: ${String(error)}`);
  });
}
