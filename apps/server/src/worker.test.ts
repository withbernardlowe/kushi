// TypeScript misreads `exports.default` (it looks like CommonJS), so the
// Worker's exports are imported under another name.
import { exports as worker } from "cloudflare:workers";
import { expect, test } from "vitest";

test("/.well-known/kushi reports the API version", async () => {
  const response = await worker.default.fetch("https://kushi.test/.well-known/kushi");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ apiVersion: 1 });
});
