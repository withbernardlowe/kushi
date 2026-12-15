// The Vitest projects vite.config.ts runs: which test files go to which
// project, and the browser options of the two browser projects. They live
// here so scripts/test-projects.test.ts can check them without loading the
// whole Vite config or spawning Vitest.
import { configDefaults } from "vitest/config";

// Plain Node: lib/, core/, editor/core/, and tooling.
export const NODE_TESTS = [
  "src/lib/**/*.test.ts",
  "src/core/**/*.test.ts",
  "src/editor/core/**/*.test.ts",
  "scripts/**/*.test.ts",
  "lint/**/*.test.ts",
];

// Tests that run in a real browser. A file named `*.perf.test.ts` anywhere
// under src/ is a timing gate: it goes to the `perf` project, which runs in a
// browser, and neither `node` nor `browser` picks it up.
export const BROWSER_TESTS = [
  "src/editor/view/**/*.test.{ts,tsx}",
  "src/adapters/**/*.test.{ts,tsx}",
  "src/app/**/*.test.{ts,tsx}",
];
export const PERF_TESTS = "src/**/*.perf.test.ts";

/** What the browser projects run in, decided by vite.config.ts from the environment. */
export type BrowserSetup<Provider, Commands> = {
  readonly browserName: "chromium" | "firefox";
  readonly tracing: boolean;
  readonly provider: Provider;
  readonly commands: Commands;
};

/**
 * What the `browser` and `perf` projects share: the browser and its commands.
 * Each call builds fresh objects, because Vitest writes the project's name
 * into the browser instance; one shared object would label every browser
 * file with the last project's name.
 */
const browserTestOptions = <Provider, Commands>(setup: BrowserSetup<Provider, Commands>) => ({
  // With several test files at once, Firefox now and then drops a
  // mouse drag (seen in editor.selection and editor.headings); one
  // file at a time it does not. Chromium keeps running them at once.
  fileParallelism: setup.browserName !== "firefox" && !setup.tracing,
  provide: { tracing: setup.tracing },
  browser: {
    enabled: true,
    headless: true,
    provider: setup.provider,
    instances: [{ browser: setup.browserName }],
    commands: { ...setup.commands },
  },
});

/** The `test.projects` of vite.config.ts. */
export const testProjects = <Provider, Commands>(setup: BrowserSetup<Provider, Commands>) => [
  {
    // lib/, core/, editor/core/, and tooling: no DOM, plain Node.
    test: {
      name: "node",
      environment: "node",
      include: NODE_TESTS,
      exclude: [...configDefaults.exclude, PERF_TESTS],
    },
  },
  {
    // editor/view/, adapters/, app/: a real browser, never jsdom (see docs/agents/testing.md).
    extends: true,
    test: {
      name: "browser",
      include: BROWSER_TESTS,
      exclude: [...configDefaults.exclude, PERF_TESTS],
      ...browserTestOptions(setup),
    },
  },
  {
    // The timing gates: how long an input takes depends on how busy the
    // machine is, so they stay out of `pnpm check` and run in
    // `pnpm test:perf` (see docs/agents/testing.md, 編輯器的效能關卡).
    extends: true,
    test: {
      name: "perf",
      include: [PERF_TESTS],
      exclude: [...configDefaults.exclude],
      ...browserTestOptions(setup),
    },
  },
];
