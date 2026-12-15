// Which Vitest project each test file lands in, read from `vitest list`, so
// the routing in vite.config.ts is checked the way Vitest itself resolves it.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { binPath, spawnPlan } from "./command.ts";

type Listed = { readonly file: string; readonly projectName: string };

const listTestFiles = async (): Promise<readonly Listed[]> => {
  const plan = spawnPlan(process.platform, binPath(process.platform, process.cwd(), "vitest"), [
    "list",
    "--filesOnly",
    "--json",
  ]);
  const env = { ...process.env, KUSHI_TEST_BROWSER: "", KUSHI_TRACE: "" };
  const { stdout } = await promisify(execFile)(plan.command, [...plan.args], {
    shell: plan.shell,
    env,
    maxBuffer: 16 * 1024 * 1024,
  });
  const parsed: unknown = JSON.parse(stdout);
  return (Array.isArray(parsed) ? parsed : []).flatMap((entry: unknown) =>
    typeof entry === "object" &&
    entry !== null &&
    "file" in entry &&
    "projectName" in entry &&
    typeof entry.file === "string" &&
    typeof entry.projectName === "string"
      ? [{ file: entry.file, projectName: entry.projectName }]
      : [],
  );
};

const projectsOf = (listed: readonly Listed[], suffix: string): readonly string[] =>
  listed.filter(({ file }) => file.endsWith(suffix)).map(({ projectName }) => projectName);

test("each test file runs in exactly one project, named after its kind", async () => {
  const listed = await listTestFiles();
  expect(projectsOf(listed, "/src/core/recent-notes/recent-notes.test.ts")).toEqual(["node"]);
  expect(projectsOf(listed, "/src/editor/view/editor.test.ts")).toEqual(["browser (chromium)"]);
  expect(projectsOf(listed, "/src/editor/view/editor.perf.test.ts")).toEqual(["perf (chromium)"]);
  const files = listed.map(({ file }) => file);
  expect(files.length).toBe(new Set(files).size);
}, 30_000);
