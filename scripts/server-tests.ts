// Whether `pnpm check:fast` runs the server's tests. They take most of its time
// (loading the Worker in workerd, not the tests themselves), and most changes
// cannot break them. The full `pnpm check` and CI always run them.
import { spawnSync } from "node:child_process";

/** What the server's tests load: a folder (ending in `/`) or a single file. */
const SERVER_TEST_INPUTS: readonly string[] = [
  "apps/server/",
  "packages/core/",
  "wrangler.jsonc",
  "vitest.config.ts",
  "scripts/test-projects.ts",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];

/** Whether a change to `paths` can break the server's tests; when they are unknown, it can. */
export const needsServerTests = (paths: readonly string[] | undefined): boolean =>
  paths === undefined ||
  paths.some((path) =>
    SERVER_TEST_INPUTS.some((input) =>
      input.endsWith("/") ? path.startsWith(input) : path === input,
    ),
  );

/**
 * Paths, from the repo root `dir`, that differ from where this branch left
 * `origin/main`: committed, uncommitted, and untracked but not ignored. A moved
 * file is listed under both paths. Undefined when git cannot tell.
 */
export const changedSinceMain = (dir: string): readonly string[] | undefined => {
  const git = (...args: readonly string[]): string | undefined => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    return result.status === 0 ? result.stdout : undefined;
  };
  const base = git("merge-base", "origin/main", "HEAD")?.trim();
  if (base === undefined) return undefined;
  // -z: paths as they are, where git would otherwise quote non-ASCII names.
  const tracked = git("diff", "--name-only", "--no-renames", "-z", base);
  const untracked = git("ls-files", "--others", "--exclude-standard", "-z");
  if (tracked === undefined || untracked === undefined) return undefined;
  return `${tracked}${untracked}`.split("\0").filter((path) => path !== "");
};
