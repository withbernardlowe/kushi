import { describe, expect, test } from "vitest";
import { parseJsonc } from "./jsonc.ts";

describe("parseJsonc", () => {
  test("reads wrangler.jsonc's comments and trailing commas", () => {
    const jsonc = `{
      // a comment with "quotes"
      "$schema": "node_modules/wrangler/config-schema.json",
      /* a block
         comment */
      "routes": ["https://a.example.com/*", "x//y"],
      "assets": { "run_worker_first": ["/auth/*", "/setup",], },
    }`;
    expect(parseJsonc(jsonc)).toEqual({
      $schema: "node_modules/wrangler/config-schema.json",
      routes: ["https://a.example.com/*", "x//y"],
      assets: { run_worker_first: ["/auth/*", "/setup"] },
    });
  });

  test("keeps escaped quotes inside strings", () => {
    expect(parseJsonc(String.raw`{ "a": "say \"hi\" // not a comment", }`)).toEqual({
      a: 'say "hi" // not a comment',
    });
  });
});
