import { expect, test } from "vitest";
import { type Descriptions, describe, UnknownCommand } from "./errors.ts";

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
