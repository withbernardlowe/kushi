import { describe, expect, test } from "vitest";
import { VaultAccessFailed, FileNotFound } from "../../core/vault/index.ts";
import { notePath } from "../../core/vault/vault-contract.ts";
import { ServerFailed } from "../protocol.ts";
import { createMemoryRecorder, failureOf } from "./index.ts";

describe("an expected error in an event", () => {
  test("is its tag, without its path", () => {
    expect(failureOf(new FileNotFound(notePath("獨特.md")))).toEqual({ error: "FileNotFound" });
  });

  test("tells a known error or exception under it by name alone", () => {
    const causes = [
      new ServerFailed(500),
      Object.assign(new Error("獨特"), { name: "NotAllowedError" }),
    ];
    expect(causes.map((cause) => failureOf(new VaultAccessFailed(cause)))).toEqual([
      { error: "VaultAccessFailed", cause: "ServerFailed", status: 500 },
      { error: "VaultAccessFailed", cause: "NotAllowedError" },
    ]);
  });

  test("tells the status a server failed with, whether it is the error or lies under one", () => {
    expect(failureOf(new ServerFailed(503))).toEqual({ error: "ServerFailed", status: 503 });
    expect(failureOf(new VaultAccessFailed(new ServerFailed(503)))).toMatchObject({ status: 503 });
  });

  test("tells the status of any error that has one, as signing in does", () => {
    const refused = { _tag: "TokenRefused", status: 400 } as const;
    expect(failureOf(refused)).toEqual({ error: "TokenRefused", status: 400 });
  });

  test("is recorded with its status", () => {
    const recorder = createMemoryRecorder();
    recorder.record({
      _tag: "ConnectionChanged",
      server: "unreachable",
      waiting: 0,
      ...failureOf(new ServerFailed(503)),
    });
    expect(recorder.events).toMatchObject([{ error: "ServerFailed", status: 503 }]);
  });

  test("tells no other cause: it could be any text", () => {
    const causes = [{ _tag: "獨特" }, Object.assign(new Error(""), { name: "獨特" }), "獨特"];
    expect(causes.map((cause) => failureOf(new VaultAccessFailed(cause)).cause)).toEqual([
      "other",
      "other",
      "not-an-error",
    ]);
  });
});
