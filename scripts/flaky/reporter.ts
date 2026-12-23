// The Vitest reporter `pnpm check` adds next to the usual one: after the run it
// writes the tests that failed a try to the results file
// (scripts/flaky/results.ts), for the CI step after the tests
// (scripts/flaky/record.ts) and, locally, `pnpm flaky:observe`. It prints
// nothing. While the tests run it also keeps a list of the test files running,
// for when `pnpm check` has to stop a stuck run. Only in CI a failed test gets one retry (scripts/test-projects.ts).
// KUSHI_FLAKY_RESULTS writes the file elsewhere.
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { dirname, relative } from "node:path";
import type { Reporter, TestCase, TestModule, Vitest } from "vitest/node";
import { RESULTS_FILE, RUNNING_FILE, type ResultsFile, type RetriedTest } from "./results.ts";

/** The test as the results file has it, or undefined when it passed the first time. */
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
  readonly #running = new Set<string>();

  onInit(vitest: Vitest): void {
    this.#root = vitest.config.root;
    mkdirSync(dirname(RUNNING_FILE), { recursive: true });
  }

  // Queued is when a worker takes the file, before it loads it: a file can
  // also get stuck while loading.
  onTestModuleQueued(module: TestModule): void {
    this.#running.add(this.#label(module));
    this.#writeRunning();
  }

  onTestModuleEnd(module: TestModule): void {
    this.#running.delete(this.#label(module));
    this.#writeRunning();
  }

  #label(module: TestModule): string {
    const file = relative(this.#root, module.moduleId).replaceAll("\\", "/");
    return `${file} (${module.project.name})`;
  }

  /** Synchronous, so the list is right even if this process gets stuck next. */
  #writeRunning(): void {
    writeFileSync(RUNNING_FILE, [...this.#running].join("\n"));
  }

  async onTestRunEnd(testModules: ReadonlyArray<TestModule>): Promise<void> {
    const tests = testModules.flatMap((module) =>
      Array.from(module.children.allTests()).flatMap((test) => {
        const found = retried(this.#root, test);
        return found === undefined ? [] : [found];
      }),
    );
    const file: ResultsFile = {
      version: 1,
      finishedAt: new Date().toISOString(),
      load: process.platform === "win32" ? null : (loadavg()[0] ?? null),
      tests,
    };
    const path = process.env["KUSHI_FLAKY_RESULTS"] ?? RESULTS_FILE;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(file, null, 2)}\n`);
  }
}
