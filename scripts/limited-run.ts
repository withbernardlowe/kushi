// Runs a command for at most a given time. One that takes longer is stopped
// together with every process it started, so nothing stuck stays behind
// (`pnpm check` uses it for each step).
import { spawn, spawnSync } from "node:child_process";
import type { SpawnPlan } from "./command.ts";

export type LimitedRun = {
  /** Null when a signal ended the command, or the limit did. */
  readonly code: number | null;
  readonly output: string;
  readonly timedOut: boolean;
};

type Options = {
  readonly limitMs: number;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
};

/** `pid` and every process under it, parents first. */
const processTree = (pid: number): readonly number[] => {
  const { stdout } = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const rows = (stdout ?? "").split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const tree = [pid];
  // The loop also visits the pids it adds.
  for (const parent of tree) {
    for (const [child, ppid] of rows) {
      if (child !== undefined && ppid === parent && !tree.includes(child)) tree.push(child);
    }
  }
  return tree;
};

/**
 * Ends `pid` and every process under it, at once: a stuck process may not
 * answer a polite signal. It follows parents rather than ending a process
 * group, because Playwright gives each browser a group of its own. For the same
 * reason the command is not given its own group: it stays in ours, so Ctrl+C
 * reaches it.
 */
const killTree = (pid: number): void => {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"]);
    return;
  }
  for (const each of processTree(pid)) {
    try {
      process.kill(each, "SIGKILL");
    } catch {
      // It ended since `ps` listed it.
    }
  }
};

export const limitedRun = (plan: SpawnPlan, { limitMs, cwd, env }: Options): Promise<LimitedRun> =>
  new Promise((resolve) => {
    const child = spawn(plan.command, plan.args, { cwd, env, shell: plan.shell });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const timer = setTimeout(() => {
      // Once the command has exited its pid may belong to another program;
      // then only something it left behind is holding the pipes.
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        killTree(child.pid);
      }
      // Do not wait for "close": a process that survived could hold the pipes
      // open, and with them this run.
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      resolve({ code: null, output, timedOut: true });
    }, limitMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: String(error), timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output, timedOut: false });
    });
  });
