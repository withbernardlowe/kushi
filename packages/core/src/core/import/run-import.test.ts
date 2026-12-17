import { describe, expect, test } from "vitest";
import { err, ok } from "../../lib/result/index.ts";
import { encodeUtf8 } from "../../lib/utf8/index.ts";
import { createMemoryVault } from "../vault/memory-vault.ts";
import { notePath } from "../vault/vault-contract.ts";
import type { ImportPlan } from "./import-plan.ts";
import { runImport } from "./run-import.ts";

const plan = (overrides: Partial<ImportPlan>): ImportPlan => ({
  folders: [],
  files: [],
  renamed: [],
  skipped: [],
  excluded: [],
  unnamable: [],
  ...overrides,
});

const contents: Record<string, string> = { "aaa/ccc.md": "# ccc\n", "aaa/d.md": "d" };
const read = async (from: string) => {
  const text = contents[from];
  return text === undefined ? err({ _tag: "Gone" as const }) : ok(encodeUtf8(text));
};

describe("running an import", () => {
  test("makes the folders, empty ones too, then writes each file", async () => {
    const vault = createMemoryVault({ name: "v", files: {}, folders: ["專案"] });
    const progress: number[] = [];
    const outcome = await runImport(
      plan({
        folders: [notePath("專案/aaa"), notePath("專案/aaa/bbb")],
        files: [{ from: "aaa/ccc.md", to: notePath("專案/aaa/ccc.md"), size: 6 }],
      }),
      { read, writer: vault, onProgress: (done) => progress.push(done) },
    );
    expect(outcome.failed).toEqual([]);
    expect(outcome.written.map((file) => file.to)).toEqual(["專案/aaa/ccc.md"]);
    expect(vault.textOf("專案/aaa/ccc.md")).toBe("# ccc\n");
    const listed = await vault.listTree();
    expect(JSON.stringify(listed)).toContain('"path":"專案/aaa/bbb"');
    expect(progress.at(-1)).toBe(1);
  });

  test("goes on past a file it cannot read or write, and says which", async () => {
    const vault = createMemoryVault({ name: "v", files: { "taken.md": "原本的" } });
    const outcome = await runImport(
      plan({
        files: [
          { from: "missing.md", to: notePath("missing.md"), size: 1 },
          { from: "aaa/d.md", to: notePath("taken.md"), size: 1 },
          { from: "aaa/ccc.md", to: notePath("ccc.md"), size: 6 },
        ],
      }),
      { read, writer: vault, concurrency: 2 },
    );
    expect(outcome.failed.map((file) => file.from).toSorted()).toEqual(["aaa/d.md", "missing.md"]);
    expect(outcome.written.map((file) => file.to)).toEqual(["ccc.md"]);
    expect(vault.textOf("taken.md")).toBe("原本的");
  });
});
