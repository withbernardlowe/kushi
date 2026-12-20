// SessionStart hook: bring a freshly created worktree up to the latest
// origin/main.
import { needsInstall, sessionStartDecision, syncPlan, type Sync } from "./decisions.ts";
import {
  answer,
  changedFiles,
  commitOf,
  fastForward,
  fetchMain,
  isClean,
  readEvent,
  runCommand,
  workDir,
} from "./io.ts";

const syncWithMain = (dir: string): Sync | undefined => {
  const head = commitOf(dir, "HEAD");
  if (head === undefined) return undefined;
  const remoteBefore = commitOf(dir, "origin/main");
  if (head !== remoteBefore) return undefined; // not a fresh worktree; skip the fetch too
  const clean = isClean(dir);
  if (!clean) return undefined;
  fetchMain(dir);
  const plan = syncPlan({ head, clean, remoteBefore, remoteAfter: commitOf(dir, "origin/main") });
  if (plan._tag === "Stay" || !fastForward(dir, plan.to)) return undefined;
  if (needsInstall(changedFiles(dir, plan.from, plan.to))) {
    runCommand(dir, "pnpm", ["install", "--frozen-lockfile"]);
  }
  return { from: plan.from, to: plan.to };
};

answer(sessionStartDecision(syncWithMain(workDir(readEvent()))));
