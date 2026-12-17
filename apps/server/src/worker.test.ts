// TypeScript misreads `exports.default` (it looks like CommonJS), so the
// Worker's exports are imported under another name.
import { env, exports as worker } from "cloudflare:workers";
import { createExecutionContext } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import handler from "./index.ts";

test("/.well-known/kushi reports the API version", async () => {
  const response = await worker.default.fetch("https://kushi.test/.well-known/kushi");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ apiVersion: 1 });
});

test("/.well-known/kushi can be read by a Kushi app on another origin", async () => {
  const response = await worker.default.fetch("https://kushi.test/.well-known/kushi", {
    headers: { Origin: "https://app.example.com" },
  });

  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
});

// The deploy wizard's "server only" choice deploys without the app's static
// files, so there is no ASSETS binding.
describe("deployed without the app", () => {
  const { ASSETS: _assets, ...serverOnly } = env;

  test("the sign-in pages still work", async () => {
    const response = await handler.fetch(
      new Request("https://kushi.test/login"),
      serverOnly,
      createExecutionContext(),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  test("an app path is not found", async () => {
    const response = await handler.fetch(
      new Request("https://kushi.test/notes/a"),
      serverOnly,
      createExecutionContext(),
    );

    expect(response.status).toBe(404);
  });
});
