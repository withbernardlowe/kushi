// Whether a script runs in CI. Its own module, so `pnpm check` can ask
// without loading Vitest.

/** Whether the CI environment variable says this runs in CI. */
export const runsInCi = (value: string | undefined): boolean =>
  value !== undefined && value !== "" && value !== "0" && value !== "false";
