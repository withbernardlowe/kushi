import { execFileSync } from "node:child_process";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import type { Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { configDefaults, defineConfig } from "vitest/config";
import { browserCommands } from "./scripts/browser-commands.ts";
import { colorToken, readTokensCss } from "./scripts/color-tokens.ts";
import { traceCommands, tracingRequested } from "./scripts/trace.ts";

// The commit the build shows, to tell which version is deployed. CI passes
// it in KUSHI_COMMIT_SHA: on a pull request that is the PR head, because
// the checked-out commit is GitHub's merge commit, which the PR page never
// shows. Local builds, and an unset or empty variable, fall back to git.
const shaFromEnv = process.env["KUSHI_COMMIT_SHA"] ?? "";
const commitSha =
  shaFromEnv !== ""
    ? shaFromEnv
    : execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

// The browser tests run in Chromium. KUSHI_TEST_BROWSER=firefox runs them in
// Firefox instead; CI does that in a job of its own, so `pnpm check` stays as
// fast as one browser allows. Tests that need Chromium skip themselves
// elsewhere (see docs/agents/testing.md).
const browserFromEnv = process.env["KUSHI_TEST_BROWSER"] ?? "";
const testBrowserName = browserFromEnv === "" ? "chromium" : browserFromEnv;
if (testBrowserName !== "chromium" && testBrowserName !== "firefox") {
  throw new Error(`KUSHI_TEST_BROWSER is "${testBrowserName}"; use chromium or firefox.`);
}

// KUSHI_TRACE=1 makes the performance tests record a Chromium trace of each
// scenario into .vitest/traces/ (see docs/agents/testing.md). Tracing is
// browser-wide, so test files then run one at a time.
const tracing = tracingRequested(process.env["KUSHI_TRACE"]);
if (tracing && testBrowserName !== "chromium") {
  throw new Error("KUSHI_TRACE records Chromium traces; unset KUSHI_TEST_BROWSER or KUSHI_TRACE.");
}

// Playwright ships only an x64 Chromium for Windows. On Windows on ARM it runs
// emulated, so there the browser tests use the native Edge, which is Chromium
// too: comparing the editor's versions should measure native speed, and
// emulation makes the tests much slower.
const browserProvider =
  testBrowserName === "chromium" && process.platform === "win32" && process.arch === "arm64"
    ? playwright({ launchOptions: { channel: "msedge" } })
    : playwright();

// The manifest and theme-color cannot use CSS variables, so they take the
// colours from tokens.css at build time. The manifest takes one colour: light.
const tokens = readTokensCss();
const lightPaper = colorToken(tokens, "light", "paper");
const darkPaper = colorToken(tokens, "dark", "paper");

/** Browser chrome colour per colour scheme, matching the page background. */
const themeColor = (): Plugin => ({
  name: "kushi:theme-color",
  transformIndexHtml: () =>
    (
      [
        ["light", lightPaper],
        ["dark", darkPaper],
      ] as const
    ).map(([scheme, color]) => ({
      tag: "meta",
      attrs: { name: "theme-color", content: color, media: `(prefers-color-scheme: ${scheme})` },
      injectTo: "head",
    })),
});

/**
 * Emits version.json with the full commit. The app fetches it past every
 * cache to tell whether a newer version is deployed, even when its service
 * worker has not noticed yet.
 */
const versionJson = (): Plugin => ({
  name: "kushi:version-json",
  apply: "build",
  generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "version.json",
      source: `${JSON.stringify({ commit: commitSha })}\n`,
    });
  },
});

// Tests that run in a real browser. A file named `*.perf.test.ts` anywhere
// under src/ is a timing gate: it goes to the `perf` project, which runs in a
// browser, and neither `node` nor `browser` picks it up.
const BROWSER_TESTS = [
  "src/editor/view/**/*.test.{ts,tsx}",
  "src/adapters/**/*.test.{ts,tsx}",
  "src/app/**/*.test.{ts,tsx}",
];
const PERF_TESTS = "src/**/*.perf.test.ts";

/**
 * What the `browser` and `perf` projects share: the browser and its commands.
 * Each project gets a fresh copy, because Vitest writes the project's name
 * into the browser instance; one shared object would label every browser
 * file with the last project's name.
 */
const browserTestOptions = () => ({
  // With several test files at once, Firefox now and then drops a
  // mouse drag (seen in editor.selection and editor.headings); one
  // file at a time it does not. Chromium keeps running them at once.
  fileParallelism: testBrowserName !== "firefox" && !tracing,
  provide: { tracing },
  browser: {
    enabled: true,
    headless: true,
    provider: browserProvider,
    instances: [{ browser: testBrowserName } as const],
    commands: { ...browserCommands, ...traceCommands },
  },
});

export default defineConfig({
  define: {
    "import.meta.env.VITE_COMMIT_SHORT": JSON.stringify(commitSha.slice(0, 7)),
  },
  plugins: [
    // Reads tsr.config.json; must come before react() so route files are split first.
    tanstackRouter(),
    react(),
    themeColor(),
    versionJson(),
    VitePWA({
      // The app decides when a waiting version takes over: right away when it
      // is found on load, after the viewer taps 更新 when found in use. See
      // src/app/update/ and issue #34.
      registerType: "prompt",
      // src/app/update/ registers through virtual:pwa-register.
      injectRegister: false,
      // No service worker in `pnpm dev`, so caching never gets in the way of development.
      devOptions: { enabled: false },
      manifest: {
        name: "Kushi",
        short_name: "Kushi",
        lang: "zh-Hant",
        start_url: "/",
        display: "standalone",
        background_color: lightPaper,
        theme_color: lightPaper,
        icons: [
          { src: "pwa-192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512.png", sizes: "512x512", type: "image/png" },
          { src: "maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png}"],
        // Fonts come in hundreds of unicode-range slices, tens of MB in all,
        // so they are not precached. Each slice a page uses is kept once
        // fetched (file names carry a hash), so text seen before reads offline.
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.destination === "font",
            handler: "CacheFirst",
            options: { cacheName: "fonts" },
          },
        ],
      },
    }),
  ],
  test: {
    projects: [
      {
        // lib/, core/, editor/core/, and tooling: no DOM, plain Node.
        test: {
          name: "node",
          environment: "node",
          include: [
            "src/lib/**/*.test.ts",
            "src/core/**/*.test.ts",
            "src/editor/core/**/*.test.ts",
            "scripts/**/*.test.ts",
            "lint/**/*.test.ts",
          ],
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
          ...browserTestOptions(),
        },
      },
      {
        // The timing gates: how long an input takes depends on how busy the
        // machine is, so they stay out of `pnpm check` and run in
        // `pnpm test:perf` (see docs/agents/testing.md, 編輯器的效能關卡).
        extends: true,
        test: { name: "perf", include: [PERF_TESTS], ...browserTestOptions() },
      },
    ],
  },
});
