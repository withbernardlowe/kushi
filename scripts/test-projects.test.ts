// Which Vitest project each test file lands in, read from the project
// definitions vitest.config.ts uses. It checks them in-process instead of
// spawning `vitest list`, which takes tens of seconds on a busy machine.
import { glob } from "node:fs/promises";
import { matchesGlob } from "node:path";
import { expect, test } from "vitest";
import { browserLaunchOptions, testProjects } from "./test-projects.ts";

const projects = testProjects({
  browserName: "chromium",
  tracing: false,
  ci: false,
  provider: { name: "fake provider" },
  commands: {},
  serverPlugins: [],
});

const matchesAny = (path: string, globs: readonly string[]): boolean =>
  globs.some((pattern) => matchesGlob(path, pattern));

/** The path as a project sees it: from its root, or undefined when outside it. */
const fromRoot = (path: string, root: string | undefined): string | undefined => {
  if (root === undefined) return path;
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : undefined;
};

/** The projects whose include matches the path (from the repo root) and whose exclude does not. */
const projectsOf = (path: string): readonly string[] =>
  projects
    .filter(({ test: options }) => {
      const local = fromRoot(path, "root" in options ? options.root : undefined);
      return (
        local !== undefined &&
        matchesAny(local, options.include) &&
        !matchesAny(local, options.exclude)
      );
    })
    .map(({ test: options }) => options.name);

test("each kind of test file runs in exactly one project, named after its kind", () => {
  expect(projectsOf("packages/core/src/lib/result.test.ts")).toEqual(["node"]);
  expect(projectsOf("packages/core/src/core/recent-notes/recent-notes.test.ts")).toEqual(["node"]);
  expect(projectsOf("packages/core/src/editor/core/model.test.ts")).toEqual(["node"]);
  expect(projectsOf("packages/core/src/sync/sync.test.ts")).toEqual(["node"]);
  // The server runs in workerd, the runtime it is deployed on.
  expect(projectsOf("apps/server/src/worker.test.ts")).toEqual(["server"]);
  expect(projectsOf("apps/server/src/vault/migrations.test.ts")).toEqual(["server"]);
  expect(projectsOf("apps/cli/src/cli.test.ts")).toEqual(["node"]);
  expect(projectsOf("scripts/check.test.ts")).toEqual(["node"]);
  expect(projectsOf("lint/layer-imports.test.ts")).toEqual(["node"]);
  expect(projectsOf("apps/web/src/editor/view/editor.test.ts")).toEqual(["browser"]);
  expect(projectsOf("apps/web/src/adapters/local/local.test.ts")).toEqual(["browser"]);
  expect(projectsOf("apps/web/src/app/shell/shell.test.tsx")).toEqual(["browser"]);
  // A timing gate goes to perf wherever it sits in the app.
  expect(projectsOf("apps/web/src/editor/view/editor.perf.test.ts")).toEqual(["perf"]);
  expect(projectsOf("apps/web/src/app/search.perf.test.ts")).toEqual(["perf"]);
});

test("every test file in the repo runs in exactly one project", async () => {
  const files = await Array.fromAsync(
    glob("{apps,packages,scripts,lint}/**/*.test.{ts,tsx}", { exclude: ["**/node_modules/**"] }),
  );
  expect(files.length).toBeGreaterThan(0);
  const misrouted = files.flatMap((file) => {
    const found = projectsOf(file.replaceAll("\\", "/"));
    return found.length === 1 ? [] : [`${file}: ${found.length === 0 ? "none" : found.join(", ")}`];
  });
  expect(misrouted).toEqual([]);
});

/** The options of a browser project, named as in vitest.config.ts. */
const browserOptionsOf = (name: string) => {
  const found = projects.find(({ test: options }) => options.name === name)?.test;
  if (found === undefined || !("browser" in found)) throw new Error(`No browser project ${name}`);
  return found;
};

test("the browser projects do not share their browser options", () => {
  // Vitest writes each project's name into its browser instance, so a shared
  // object would label every browser file with the last project's name.
  const browser = browserOptionsOf("browser");
  const perf = browserOptionsOf("perf");
  expect(browser.browser).not.toBe(perf.browser);
  expect(browser.browser.instances).not.toBe(perf.browser.instances);
  expect(browser.browser.instances[0]).not.toBe(perf.browser.instances[0]);
  expect(browser.browser.commands).not.toBe(perf.browser.commands);
  expect(browser.provide).not.toBe(perf.provide);
});

test("Firefox starts without form history, so no history dropdown eats a click (#174)", () => {
  // Firefox records every address the sign-in form sends, under the field's
  // useId id, which repeats across test files. A history dropdown that opens
  // under the field swallows the mousedown of the next click outside it.
  expect(browserLaunchOptions("firefox", "linux", "x64")).toEqual({
    firefoxUserPrefs: { "browser.formfill.enable": false },
  });
});

test("Chromium on Windows on ARM runs in the installed Edge, elsewhere in Playwright's own", () => {
  expect(browserLaunchOptions("chromium", "win32", "arm64")).toEqual({ channel: "msedge" });
  expect(browserLaunchOptions("chromium", "win32", "x64")).toEqual({});
  expect(browserLaunchOptions("chromium", "linux", "x64")).toEqual({});
});

test("in CI each test in pnpm check runs once more after it fails; locally never", () => {
  // A second try in CI tells a flaky test from a broken one (#255); locally a
  // failure must always show, so it is never hidden by a lucky retry.
  const retriesOf = (ci: boolean) =>
    Object.fromEntries(
      testProjects({
        browserName: "chromium",
        tracing: false,
        ci,
        provider: { name: "fake provider" },
        commands: {},
        serverPlugins: [],
      }).map(({ test: options }) => [options.name, options.retry]),
    );
  // The timing gates are not in pnpm check and never retry.
  expect(retriesOf(true)).toEqual({ node: 1, server: 1, browser: 1, perf: 0 });
  expect(retriesOf(false)).toEqual({ node: 0, server: 0, browser: 0, perf: 0 });
});
