import { expect, test } from "vitest";
import { ServerFailed } from "@kushi/core/sync/protocol.ts";
import { type Descriptions, describe, fromRequestError, UnknownCommand } from "./errors.ts";

test("describe needs a message and an exit code for every kind of CliError", () => {
  const unknownOnly = {
    UnknownCommand: ({ command }: UnknownCommand) => ({ message: command, code: 2 as const }),
  };
  // @ts-expect-error every other CliError tag is missing a description
  const partial: Descriptions = unknownOnly;

  expect(partial.UnknownCommand(new UnknownCommand("x")).code).toBe(
    describe(new UnknownCommand("x")).code,
  );
});

test("a server failing on a whole request: try again later, with its HTTP status", () => {
  const described = describe(fromRequestError("https://kushi.example.com", new ServerFailed(502)));

  expect(described.code).toBe(4);
  expect(described.message).toContain("HTTP 502");
});
