import { describe, expect, test } from "vitest";
import { VaultAccessFailed, FileNotFound } from "../../core/vault/index.ts";
import { notePath } from "../../core/vault/vault-contract.ts";
import { ServerFailed } from "../protocol.ts";
import { failureOf } from "./index.ts";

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
      { error: "VaultAccessFailed", cause: "ServerFailed" },
      { error: "VaultAccessFailed", cause: "NotAllowedError" },
    ]);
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
