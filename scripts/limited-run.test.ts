import { expect, test } from "vitest";
import { limitedRun } from "./limited-run.ts";

const node = (script: string) => ({
  command: process.execPath,
  args: ["-e", script],
  shell: false,
});

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("gives back the output and exit code of a command that ends in time", async () => {
  const run = await limitedRun(node("console.log('out'); process.exitCode = 3"), {
    limitMs: 60_000,
  });
  expect(run).toEqual({ code: 3, output: "out\n", timedOut: false });
});

test(
  "stops a command that never ends, with the process it started",
  { timeout: 15_000 },
  async () => {
    // Like Playwright's browsers, the child leads its own process group; it
    // also holds the output pipe, which would keep the run from ending.
    const run = await limitedRun(
      node(`
      const { spawn } = require("node:child_process");
      const forever = "setInterval(() => {}, 1000)";
      const child = spawn(process.execPath, ["-e", forever], { detached: true, stdio: "inherit" });
      console.log(process.pid + " " + child.pid);
      setInterval(() => {}, 1000);
    `),
      { limitMs: 1_500 },
    );
    expect(run.timedOut).toBe(true);
    expect(run.code).toBeNull();
    const pids = run.output.trim().split(" ").map(Number);
    expect(pids).toHaveLength(2);
    await expect.poll(() => pids.filter(isRunning), { timeout: 5_000 }).toEqual([]);
  },
);
