// The Vitest projects vitest.config.ts runs: which test files go to which
// project, and the browser options of the two browser projects. They live
// here so scripts/test-projects.test.ts can check them without loading the
// whole Vite config or spawning Vitest.
import { configDefaults } from "vitest/config";

// Plain Node, globs from the repo root: the packages without a DOM that do
// not run in workerd (@kushi/core, the CLI), and tooling.
export const NODE_TESTS = [
  "packages/*/src/**/*.test.ts",
  "apps/cli/src/**/*.test.ts",
  "scripts/**/*.test.ts",
  "lint/**/*.test.ts",
];

// The browser projects run from the app's folder, with its Vite config, so
// their globs start there.
export const WEB_ROOT = "apps/web";
export const WEB_VITE_CONFIG = `./${WEB_ROOT}/vite.config.ts`;

// Tests that run in a real browser: the whole app (editor/view/, adapters/,
// app/). A file named `*.perf.test.ts` is a timing gate: it goes to the
// `perf` project, which runs in a browser, and neither `node` nor `browser`
// picks it up.
export const BROWSER_TESTS = ["src/**/*.test.{ts,tsx}"];
export const PERF_TESTS = "src/**/*.perf.test.ts";

// The server's tests run in workerd, the runtime the Worker is deployed on,
// through @cloudflare/vitest-plugin (its plugin comes from vitest.config.ts).
export const SERVER_TESTS = ["apps/server/src/**/*.test.ts"];

/**
 * The Playwright launch options of the browser the browser projects run in.
 *
 * Playwright ships only an x64 Chromium for Windows. On Windows on ARM it runs
 * emulated, so there the browser tests use the native Edge, which is Chromium
 * too: comparing the editor's versions should measure native speed, and
 * emulation makes the tests much slower.
 *
 * Firefox starts with form history off. It records every address a test sends
 * through the sign-in form, under the field's `useId` id, which repeats from
 * one test file to the next; a later file then may get a history dropdown
 * under that field, and the click outside it that closes it loses its
 * mousedown, so 登入 never submits (#174). The app's own `autocomplete` stays.
 */
export const browserLaunchOptions = (
  browserName: "chromium" | "firefox",
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): { readonly channel?: string; readonly firefoxUserPrefs?: Record<string, boolean> } => {
  if (browserName === "firefox") return { firefoxUserPrefs: { "browser.formfill.enable": false } };
  return platform === "win32" && arch === "arm64" ? { channel: "msedge" } : {};
};

/**
 * What the browser projects run in, decided by vitest.config.ts from the
 * environment, and the plugins that run the server's tests in workerd.
 * `ci` is whether the tests run in CI, where a failed test gets one retry.
 */
export type BrowserSetup<Provider, Commands, ServerPlugins> = {
  readonly browserName: "chromium" | "firefox";
  readonly tracing: boolean;
  readonly ci: boolean;
  readonly provider: Provider;
  readonly commands: Commands;
  readonly serverPlugins: ServerPlugins;
};

/** The size of the page the tests run in, in CSS pixels. */
type Viewport = { readonly width: number; readonly height: number };

/**
 * The app's tests run on a computer's window: Vitest's own default (414×896)
 * is narrow enough for the phone layout. Tests of the phone layout ask for
 * a phone's screen (`showOnPhone` in apps/web/src/app/testing.tsx), and
 * apps/web/src/test-setup.ts puts this one back before the next test.
 */
const DESKTOP_VIEWPORT: Viewport = { width: 1280, height: 800 };

/**
 * What the `browser` and `perf` projects share: the browser and its commands.
 * Each call builds fresh objects, because Vitest writes the project's name
 * into the browser instance; one shared object would label every browser
 * file with the last project's name.
 */
const browserTestOptions = <Provider, Commands>(
  setup: BrowserSetup<Provider, Commands, unknown>,
  viewport?: Viewport,
) => ({
  // With several test files at once, Firefox now and then drops a
  // mouse drag (seen in editor.selection and editor.headings); one
  // file at a time it does not. Chromium keeps running them at once.
  fileParallelism: setup.browserName !== "firefox" && !setup.tracing,
  provide: { tracing: setup.tracing },
  browser: {
    enabled: true,
    headless: true,
    provider: setup.provider,
    ...(viewport === undefined ? {} : { viewport }),
    instances: [{ browser: setup.browserName }],
    commands: { ...setup.commands },
  },
});

/** The `test.projects` of vitest.config.ts. */
export const testProjects = <Provider, Commands, ServerPlugins>(
  setup: BrowserSetup<Provider, Commands, ServerPlugins>,
) => {
  // In CI a failed test runs once more: passing then marks it flaky, and
  // scripts/flaky/ lists it in the job summary; failing again fails the job.
  // Locally it never retries, so a failure always shows (#255).
  const retry = setup.ci ? 1 : 0;
  return [
    {
      // Packages without a DOM, and tooling: plain Node.
      test: {
        name: "node",
        retry,
        environment: "node",
        include: NODE_TESTS,
        exclude: [...configDefaults.exclude, `**/${PERF_TESTS}`],
      },
    },
    {
      // The server: the Worker and its Durable Objects, in workerd.
      plugins: setup.serverPlugins,
      test: {
        name: "server",
        retry,
        include: SERVER_TESTS,
        exclude: [...configDefaults.exclude],
        // The first request a test file sends to the Worker loads the Worker's
        // whole module graph through Vite (passkey libraries included): about
        // 3s alone, over 5s under a full `pnpm check`. Vitest's default 5s
        // timeout would fail whichever test sends that first request.
        testTimeout: 30_000,
      },
    },
    {
      // The app: a real browser, never jsdom (see docs/agents/testing.md).
      extends: WEB_VITE_CONFIG,
      test: {
        name: "browser",
        retry,
        root: WEB_ROOT,
        include: BROWSER_TESTS,
        // Empties localStorage before each test: files share a browser.
        setupFiles: ["src/test-setup.ts"],
        exclude: [...configDefaults.exclude, PERF_TESTS],
        // A failed diff prints every line, not only the five around each
        // change: a flaky test's diagnostics (`signInProgress`, #174) are
        // fields far from the one that failed.
        diff: { expand: true },
        ...browserTestOptions(setup, DESKTOP_VIEWPORT),
      },
    },
    {
      // The timing gates: how long an input takes depends on how busy the
      // machine is, so they stay out of `pnpm check` and run in
      // `pnpm test:perf` (see docs/agents/testing.md, 編輯器的效能關卡).
      extends: WEB_VITE_CONFIG,
      test: {
        name: "perf",
        // A timing gate measures; a second try would hide a slow first one.
        retry: 0,
        root: WEB_ROOT,
        include: [PERF_TESTS],
        exclude: [...configDefaults.exclude],
        ...browserTestOptions(setup),
      },
    },
  ];
};
