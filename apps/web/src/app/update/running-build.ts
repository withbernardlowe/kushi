import { resetApp } from "./reset.ts";

/** The build that runs: its commit's short hash, and how to reset it when it is stuck. */
export const runningBuild = {
  commit: import.meta.env.VITE_COMMIT_SHORT,
  reset: () => resetApp(() => location.reload()),
};
