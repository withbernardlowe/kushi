// Chromium traces of the performance tests, for finding where an input's
// time goes when a performance gate fails. KUSHI_TRACE=1 turns them on (see
// vitest.config.ts); apps/web/src/editor/view/performance-testing.ts starts and stops
// one around each scenario's measured samples through these commands.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserCommand } from "vitest/node";

/** Where traces are written: under .vitest/, which git ignores. */
export const TRACE_DIRECTORY = fileURLToPath(new URL("../.vitest/traces/", import.meta.url));

/** Whether the KUSHI_TRACE environment variable asks for traces. */
export const tracingRequested = (value: string | undefined): boolean =>
  value !== undefined && value !== "" && value !== "0";

/**
 * The file name of a test's trace: the test file's name without `.ts`, then
 * the full test name with every run of characters a file name cannot hold
 * (or that are awkward in a shell) turned into one `-`. A name already in
 * `taken` gets the first free `-2`, `-3`… suffix; the result is added to it.
 */
export const traceFileName = (testFile: string, testName: string, taken: Set<string>): string => {
  const slug = testName
    .replaceAll(/[^\p{L}\p{N}._]+/gu, "-")
    .replaceAll(/^-+|-+$/g, "")
    .toLowerCase();
  const stem = `${basename(testFile).replace(/\.ts$/, "")}--${slug}`;
  let name = `${stem}.json`;
  for (let suffix = 2; taken.has(name); suffix++) name = `${stem}-${suffix}.json`;
  taken.add(name);
  return name;
};

/**
 * What DevTools' Performance panel records: the timeline, JS samples with
 * their stacks, user timings (the samples' marks) and input latency.
 */
const CATEGORIES = [
  "-*",
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-devtools.timeline.frame",
  "disabled-by-default-devtools.timeline.stack",
  "toplevel",
  "v8.execute",
  "disabled-by-default-v8.cpu_profiler",
  "blink.console",
  "blink.user_timing",
  "latencyInfo",
];

/** Trace file names written in this run, so two traces never share one. */
const written = new Set<string>();

const browserOf = (context: Parameters<BrowserCommand>[0]) => {
  const browser = context.page.context().browser();
  if (browser === null) throw new Error("the test page has no browser to trace");
  return browser;
};

/** Starts recording a Chromium trace of the test page. */
const startTrace: BrowserCommand = async (context) => {
  await browserOf(context).startTracing(context.page, { categories: CATEGORIES });
};

/**
 * Stops the trace `startTrace` began and writes it, as the `traceEvents`
 * JSON DevTools opens, to TRACE_DIRECTORY, and prints the file's path.
 */
const stopTrace: BrowserCommand<[testName: string]> = async (context, testName) => {
  const trace = await browserOf(context).stopTracing();
  mkdirSync(TRACE_DIRECTORY, { recursive: true });
  const path = `${TRACE_DIRECTORY}${traceFileName(context.testPath ?? "unknown", testName, written)}`;
  writeFileSync(path, trace);
  // Printed from here, in Node: the browser's console only reaches the
  // output when a test fails.
  process.stdout.write(`Chromium trace: ${path}\n`);
};

export const traceCommands = { startTrace, stopTrace };
