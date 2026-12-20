// A `switch` that already covers every member of a union ends in
// `default: return unreachable(value);` and nothing else (docs/agents/errors.md):
// with any other default, a new member added later compiles without its case.
//
// Oxlint's switch-exhaustiveness-check can report every default of an exhaustive
// switch (allowDefaultCaseForExhaustiveSwitch: false) but not let unreachable(...)
// through, and a JS plugin rule has no types to tell a union from a plain string.
// So this runs that one rule on its own and drops the defaults that are
// unreachable(...). `pnpm check` runs it as its own step.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { binPath, spawnPlan } from "./command.ts";

const UNNECESSARY_DEFAULT =
  "The switch statement is exhaustive, so the default case is unnecessary.";
const UNREACHABLE_DEFAULT = /^default\s*:\s*\{?\s*(return\s+)?unreachable\(/;

type Problem = {
  readonly filename: string;
  readonly offset: number;
  readonly length: number;
  readonly line: number;
};

/** `value[key]` when `value` is an object (or array), otherwise undefined. */
const field = (value: unknown, key: string | number): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

/** The "default case is unnecessary" problems in oxlint's `--format json` report. */
const unnecessaryDefaults = (reportJson: string): Problem[] => {
  const diagnostics = field(JSON.parse(reportJson), "diagnostics");
  if (!Array.isArray(diagnostics)) {
    throw new Error(`Unexpected oxlint report: ${reportJson.slice(0, 200)}`);
  }
  return diagnostics.flatMap((diagnostic: unknown) => {
    if (field(diagnostic, "message") !== UNNECESSARY_DEFAULT) return [];
    const filename = field(diagnostic, "filename");
    const span = field(field(field(diagnostic, "labels"), 0), "span");
    const [offset, length, line] = ["offset", "length", "line"].map((key) => field(span, key));
    if (
      typeof filename !== "string" ||
      typeof offset !== "number" ||
      typeof length !== "number" ||
      typeof line !== "number"
    ) {
      throw new Error(`Unexpected oxlint diagnostic: ${JSON.stringify(diagnostic)}`);
    }
    return [{ filename, offset, length, line }];
  });
};

/**
 * `file:line` of each default in an exhaustive switch that is not `unreachable(...)`,
 * from oxlint's `--format json` report; `read` gives a file's text.
 */
export const strayDefaults = (reportJson: string, read: (file: string) => string): string[] =>
  unnecessaryDefaults(reportJson).flatMap(({ filename, offset, length, line }) => {
    // Oxlint's offsets count UTF-8 bytes.
    const clause = Buffer.from(read(filename))
      .subarray(offset, offset + length)
      .toString();
    const code = clause.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, " ");
    return UNREACHABLE_DEFAULT.test(code) ? [] : [`${filename}:${line}`];
  });

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Oxlint's report for this one rule over the repo, skipping what .oxlintrc.json skips. */
const lintReport = (): string => {
  const config: unknown = JSON.parse(readFileSync(join(ROOT, ".oxlintrc.json"), "utf8"));
  const ignorePatterns = field(config, "ignorePatterns");
  if (!Array.isArray(ignorePatterns)) throw new Error(".oxlintrc.json has no ignorePatterns");
  // The patterns go on the command line: in a config file oxlint reads them
  // relative to that file, which here sits in a temporary folder.
  const ignoreArgs = ignorePatterns.flatMap((pattern: unknown) => [
    "--ignore-pattern",
    String(pattern),
  ]);
  const dir = mkdtempSync(join(tmpdir(), "kushi-switch-defaults-"));
  const configPath = join(dir, "oxlintrc.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      plugins: ["typescript"],
      options: { typeAware: true },
      rules: {
        "typescript/switch-exhaustiveness-check": [
          "error",
          { allowDefaultCaseForExhaustiveSwitch: false },
        ],
      },
    }),
  );
  const plan = spawnPlan(process.platform, binPath(process.platform, ROOT, "oxlint"), [
    "--type-aware",
    "-c",
    configPath,
    ...ignoreArgs,
    "--format",
    "json",
  ]);
  const result = (() => {
    try {
      return spawnSync(plan.command, plan.args, {
        cwd: ROOT,
        shell: plan.shell,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  })();
  if (result.error !== undefined) throw result.error;
  // oxlint exits 1 when it reports problems, so only a report that is not JSON means it failed.
  if (!result.stdout.trimStart().startsWith("{")) {
    throw new Error(
      `oxlint failed (exit ${String(result.status)}):\n${result.stderr}${result.stdout}`,
    );
  }
  return result.stdout;
};

const main = (): void => {
  const stray = strayDefaults(lintReport(), (file) => readFileSync(join(ROOT, file), "utf8"));
  if (stray.length === 0) return;
  console.error(
    [
      ...stray.map(
        (at) => `${at}: this switch already covers every case, so its default never runs.`,
      ),
      "",
      "Write `default: return unreachable(value);` instead, so a case added to the union later fails the type check until it is handled here. See docs/agents/errors.md.",
    ].join("\n"),
  );
  process.exitCode = 1;
};

if (import.meta.main) main();
