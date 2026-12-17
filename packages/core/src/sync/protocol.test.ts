import { expect, test } from "vitest";
import { ok } from "../lib/result/index.ts";
import { API_VERSION, checkApiVersion, IncompatibleApiVersion } from "./protocol.ts";

test("a server speaking this client's version is compatible", () => {
  expect(checkApiVersion(API_VERSION)).toEqual(ok(undefined));
});

test.each([
  ["older than any version there was", 0],
  ["newer than this client", API_VERSION + 1],
])("a server speaking a version %s is incompatible", (_, server) => {
  expect(checkApiVersion(server)).toEqual({
    _tag: "Err",
    error: new IncompatibleApiVersion(server, API_VERSION),
  });
});
