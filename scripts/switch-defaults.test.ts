import { describe, expect, test } from "vitest";
import { strayDefaults } from "./switch-defaults.ts";

/** Oxlint's `--format json` report for one "default case is unnecessary" problem at `offset`. */
const report = (filename: string, offset: number, length: number, line: number): string =>
  JSON.stringify({
    diagnostics: [
      {
        message: "The switch statement is exhaustive, so the default case is unnecessary.",
        code: "typescript(switch-exhaustiveness-check)",
        severity: "error",
        url: "https://oxc.rs/docs/guide/usage/linter/rules/typescript/switch-exhaustiveness-check.html",
        filename,
        labels: [{ span: { offset, length, line, column: 5 } }],
      },
    ],
    number_of_files: 1,
    number_of_rules: 1,
    threads_count: 1,
    start_time: 0.1,
  });

/** A file whose exhaustive switch ends in `clause`, and where oxlint reports that clause. */
const fileEndingIn = (clause: string) => {
  // Not ASCII on purpose: oxlint counts offsets in bytes.
  const before = `// 種類\nswitch (kind) {\n  case "a":\n    return 1;\n  `;
  const source = `${before}${clause}\n}\n`;
  const offset = Buffer.byteLength(before);
  return {
    read: () => source,
    json: report("src/kind.ts", offset, Buffer.byteLength(clause), 5),
  };
};

describe("strayDefaults", () => {
  test("reports an exhaustive switch's default that is not unreachable(...)", () => {
    const { json, read } = fileEndingIn("default:\n    return undefined;");
    expect(strayDefaults(json, read)).toEqual(["src/kind.ts:5"]);
  });

  test.each([
    "default:\n    return unreachable(kind);",
    "default:\n    unreachable(kind);",
    "default: {\n    return unreachable(kind);\n  }",
    "default:\n    // Every kind is handled above.\n    return unreachable(kind);",
    "default: /* never */ return unreachable(kind);",
  ])("allows %j", (clause) => {
    const { json, read } = fileEndingIn(clause);
    expect(strayDefaults(json, read)).toEqual([]);
  });

  test("ignores other problems", () => {
    const json = JSON.stringify({
      diagnostics: [
        {
          message: "Switch is not exhaustive",
          code: "typescript(switch-exhaustiveness-check)",
          filename: "src/kind.ts",
          labels: [{ span: { offset: 0, length: 4, line: 1, column: 1 } }],
        },
      ],
    });
    expect(strayDefaults(json, () => "")).toEqual([]);
  });
});
