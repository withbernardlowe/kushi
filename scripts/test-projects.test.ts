// Which Vitest project each test file lands in, read from the project
// definitions vite.config.ts uses. It checks them in-process instead of
// spawning `vitest list`, which takes tens of seconds on a busy machine.
import { glob } from "node:fs/promises";
import { matchesGlob } from "node:path";
import { expect, test } from "vitest";
import { testProjects } from "./test-projects.ts";

const projects = testProjects({
  browserName: "chromium",
  tracing: false,
  provider: { name: "fake provider" },
  commands: {},
});

const matchesAny = (path: string, globs: readonly string[]): boolean =>
  globs.some((pattern) => matchesGlob(path, pattern));

/** The projects whose include matches the path and whose exclude does not. */
const projectsOf = (path: string): readonly string[] =>
  projects
    .filter(
      ({ test: options }) =>
        matchesAny(path, options.include) && !matchesAny(path, options.exclude),
    )
    .map(({ test: options }) => options.name);

test("each kind of test file runs in exactly one project, named after its kind", () => {
  expect(projectsOf("src/lib/result.test.ts")).toEqual(["node"]);
  expect(projectsOf("src/core/recent-notes/recent-notes.test.ts")).toEqual(["node"]);
  expect(projectsOf("src/editor/core/model.test.ts")).toEqual(["node"]);
  expect(projectsOf("scripts/check.test.ts")).toEqual(["node"]);
  expect(projectsOf("lint/layer-imports.test.ts")).toEqual(["node"]);
  expect(projectsOf("src/editor/view/editor.test.ts")).toEqual(["browser"]);
  expect(projectsOf("src/adapters/local/local.test.ts")).toEqual(["browser"]);
  expect(projectsOf("src/app/shell/shell.test.tsx")).toEqual(["browser"]);
  // A timing gate goes to perf wherever it sits under src/.
  expect(projectsOf("src/editor/view/editor.perf.test.ts")).toEqual(["perf"]);
  expect(projectsOf("src/core/search/search.perf.test.ts")).toEqual(["perf"]);
  expect(projectsOf("src/lib/text.perf.test.ts")).toEqual(["perf"]);
});

test("every test file in the repo runs in exactly one project", async () => {
  const files = await Array.fromAsync(
    glob("{src,scripts,lint}/**/*.test.{ts,tsx}", { exclude: ["**/node_modules/**"] }),
  );
  expect(files.length).toBeGreaterThan(0);
  const misrouted = files.flatMap((file) => {
    const found = projectsOf(file.replaceAll("\\", "/"));
    return found.length === 1 ? [] : [`${file}: ${found.length === 0 ? "none" : found.join(", ")}`];
  });
  expect(misrouted).toEqual([]);
});

/** The options of a browser project, named as in vite.config.ts. */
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
