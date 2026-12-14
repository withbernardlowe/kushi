/**
 * The pure half of `pnpm perf:compare` (scripts/perf/compare.ts): the order
 * the two versions are measured in, the statistics, the verdict, and the
 * report. The command itself builds, drives the browser, and prints.
 */

/** The middle of `samples`: the mean of the two middle ones when their number is even. NaN when empty. */
export const median = (samples: readonly number[]): number => {
  const sorted = samples.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? Number.NaN;
  return ((sorted[middle - 1] ?? Number.NaN) + (sorted[middle] ?? Number.NaN)) / 2;
};

/** The two versions compared: the anchor in the repo, and the working tree. */
export type Version = "anchor" | "current";

/**
 * The order to take `rounds` samples of each version in: one of each per
 * round, the first one swapping every round, so a change in the machine's
 * load lands on both versions alike.
 */
export const interleaved = (rounds: number): (readonly [Version, Version])[] =>
  Array.from({ length: rounds }, (_, round) =>
    round % 2 === 0 ? (["anchor", "current"] as const) : (["current", "anchor"] as const),
  );

/** How much slower than the anchor a scenario may be: its median over the anchor's. */
export const LIMIT = 1.2;

/** One scenario's samples, in ms, from both versions. */
export type ScenarioSamples = {
  readonly scenario: string;
  readonly anchor: readonly number[];
  readonly current: readonly number[];
};

/** One scenario's medians, in ms, and whether the current version is too slow. */
export type Verdict = {
  readonly scenario: string;
  readonly anchor: number;
  readonly current: number;
  readonly ratio: number;
  readonly slower: boolean;
};

/** Compares each scenario's medians; slower means more than `LIMIT` times the anchor's. */
export const judge = (results: readonly ScenarioSamples[]): Verdict[] =>
  results.map(({ scenario, anchor, current }) => {
    const ratio = median(current) / median(anchor);
    return {
      scenario,
      anchor: median(anchor),
      current: median(current),
      ratio,
      slower: ratio > LIMIT,
    };
  });

/** Where the anchor's commit is written, relative to the repo root. */
export const ANCHOR_FILE = "scripts/perf/anchor.txt";

const table = (verdicts: readonly Verdict[]): string => {
  const rows = [
    ["scenario", "anchor", "current", "ratio", ""],
    ...verdicts.map((verdict) => [
      verdict.scenario,
      `${verdict.anchor.toFixed(2)} ms`,
      `${verdict.current.toFixed(2)} ms`,
      `${verdict.ratio.toFixed(2)}×`,
      verdict.slower ? "slower" : "",
    ]),
  ];
  const widths = [0, 1, 2, 3].map((column) =>
    Math.max(...rows.map((row) => (row[column] ?? "").length)),
  );
  return rows
    .map((row) =>
      row
        .map((cell, column) =>
          column === 0 ? cell.padEnd(widths[0] ?? 0) : cell.padStart(widths[column] ?? 0),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
};

/** What `pnpm perf:compare` prints: every scenario's medians, then the verdict and, on failure, what to do. */
export const report = (verdicts: readonly Verdict[], anchor: string): string => {
  const slower = verdicts.filter((verdict) => verdict.slower).map((verdict) => verdict.scenario);
  const medians = `Median main-thread work per input, anchor ${anchor} and the working tree:\n\n${table(verdicts)}`;
  if (slower.length === 0) {
    return `${medians}\n\nperf:compare passed: no scenario is more than ${LIMIT}× the anchor (${anchor}).`;
  }
  return [
    medians,
    `perf:compare failed: ${slower.join(", ")} ${slower.length === 1 ? "is" : "are"} more than ${LIMIT}× the anchor (${anchor}).`,
    [
      "Next step, one of:",
      "- fix it: find what the change added to each input, then run pnpm perf:compare again;",
      `- or, if the cost is deliberate, move the anchor: in the same PR, put a commit of this PR's branch in ${ANCHOR_FILE} and say in the PR description why the cost is worth it. The owner approves it in review.`,
    ].join("\n"),
  ].join("\n\n");
};

/** The commit in the anchor file: its one line that is not a comment, a full hash. Undefined if there is none. */
export const anchorOf = (text: string): string | undefined => {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const [hash] = lines;
  return lines.length === 1 && hash !== undefined && /^[0-9a-f]{40}$/.test(hash) ? hash : undefined;
};
