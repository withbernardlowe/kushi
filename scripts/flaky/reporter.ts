// The Vitest reporter CI adds next to the usual one: after the run it writes
// the tests that needed a retry to the results file (scripts/flaky/results.ts),
// for the CI step after the tests (scripts/flaky/record.ts). It prints
// nothing. In CI a failed test gets one retry (scripts/test-projects.ts).
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative } from "node:path";
import type { Reporter, TestCase, TestModule, Vitest } from "vitest/node";
import { RESULTS_FILE, type ResultsFile, type RetriedTest } from "./results.ts";

/** The test as the results file has it, or undefined when it needed no retry. */
const retried = (root: string, test: TestCase): RetriedTest | undefined => {
  const result = test.result();
  const outcome =
    result.state === "failed"
      ? "failed"
      : result.state === "passed" && test.diagnostic()?.flaky === true
        ? "flaky"
        : undefined;
  if (outcome === undefined) return undefined;
  const file = relative(root, test.module.moduleId).replaceAll("\\", "/");
  const { browser } = test.project.config;
  return {
    outcome,
    // The browser stays out of the name: it is the same test in both browsers.
    fullName: `${file} > ${test.fullName}`,
    project: test.project.name,
    browser: browser.enabled ? browser.name : null,
    // A passed test keeps the errors of the tries that failed.
    errors: (result.errors ?? []).map((error) =>
      error.name === undefined || error.name === ""
        ? error.message
        : `${error.name}: ${error.message}`,
    ),
  };
};

export default class RetriedTestsReporter implements Reporter {
  #root = process.cwd();

  onInit(vitest: Vitest): void {
    this.#root = vitest.config.root;
  }

  async onTestRunEnd(testModules: ReadonlyArray<TestModule>): Promise<void> {
    const tests = testModules.flatMap((module) =>
      Array.from(module.children.allTests()).flatMap((test) => {
        const found = retried(this.#root, test);
        return found === undefined ? [] : [found];
      }),
    );
    const file: ResultsFile = { version: 1, tests };
    await mkdir(dirname(RESULTS_FILE), { recursive: true });
    await writeFile(RESULTS_FILE, `${JSON.stringify(file, null, 2)}\n`);
  }
}
