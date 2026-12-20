// Pure decisions behind the Claude Code hooks in .claude/settings.json.
import path from "node:path";

export type CommandOutcome = { readonly passed: boolean; readonly output: string };

/** JSON a hook prints on stdout; Claude Code reads `decision`, `reason`, and `systemMessage`. */
export type HookOutput = {
  readonly decision?: "block";
  readonly reason?: string;
  readonly systemMessage?: string;
  readonly hookSpecificOutput?: {
    readonly hookEventName: "SessionStart";
    readonly additionalContext: string;
  };
};

const FORMATTABLE = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonc",
  ".md",
  ".css",
  ".html",
  ".yml",
  ".yaml",
]);
const LINTABLE = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);

const isProjectFile = (file: string, projectDir: string): boolean => {
  const relative = path.relative(projectDir, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return false;
  return !relative.split(path.sep).includes("node_modules");
};

export const shouldFormat = (file: string, projectDir: string): boolean =>
  isProjectFile(file, projectDir) && FORMATTABLE.has(path.extname(file));

export const shouldLint = (file: string, projectDir: string): boolean =>
  isProjectFile(file, projectDir) && LINTABLE.has(path.extname(file));

/** After an edit: silent when lint passes, otherwise hand the agent the errors to fix now. */
export const lintFeedback = (file: string, lint: CommandOutcome): HookOutput | undefined =>
  lint.passed
    ? undefined
    : {
        decision: "block",
        reason: `Lint errors in ${file}. Fix them before moving on:\n${lint.output}`,
      };

/**
 * Where a new session's checkout stands: its HEAD, whether the working tree is
 * clean, and the commit `origin/main` named before and after a fetch
 * (undefined when it could not be resolved).
 */
export type StartPoint = {
  readonly head: string;
  readonly clean: boolean;
  readonly remoteBefore: string | undefined;
  readonly remoteAfter: string | undefined;
};

/** A fast-forward of the session's branch from one commit to another. */
export type Sync = { readonly from: string; readonly to: string };

export type SyncPlan = { readonly _tag: "Stay" } | ({ readonly _tag: "FastForward" } & Sync);

/**
 * The desktop app branches a session's worktree from the cached `origin/main`
 * without fetching. Move the branch to the fetched `origin/main` only when it
 * is untouched: clean, and still at the commit `origin/main` named before the
 * fetch. A branch started elsewhere or already worked on stays put.
 */
export const syncPlan = ({ head, clean, remoteBefore, remoteAfter }: StartPoint): SyncPlan =>
  clean && remoteAfter !== undefined && head === remoteBefore && remoteAfter !== head
    ? { _tag: "FastForward", from: head, to: remoteAfter }
    : { _tag: "Stay" };

const DEPENDENCY_FILES = new Set(["package.json", "pnpm-lock.yaml"]);

/** After a fast-forward: reinstall when the files that pin dependencies changed. */
export const needsInstall = (changedFiles: readonly string[]): boolean =>
  changedFiles.some((file) => DEPENDENCY_FILES.has(file));

const short = (commit: string): string => commit.slice(0, 7);

/** At session start: tell the user and the agent when the worktree was fast-forwarded. */
export const sessionStartDecision = (sync: Sync | undefined): HookOutput | undefined =>
  sync === undefined
    ? undefined
    : {
        systemMessage: `Fast-forwarded this worktree to the latest origin/main (${short(sync.from)} → ${short(sync.to)}).`,
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: `Before this session started, its branch was fast-forwarded from ${sync.from} to the latest origin/main, ${sync.to}.`,
        },
      };
