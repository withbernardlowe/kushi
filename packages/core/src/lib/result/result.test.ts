import { describe, expect, test } from "vitest";
import {
  err,
  mapError,
  match,
  ok,
  Panic,
  panic,
  type Result,
  tryCatch,
  unreachable,
} from "./index.ts";

class FileNotFound {
  readonly _tag = "FileNotFound";
  constructor(readonly path: string) {}
}

const describeResult = (result: Result<number, FileNotFound>): string =>
  match(result, {
    Ok: ({ value }) => `got ${value}`,
    Err: ({ error }) => `missing ${error.path}`,
  });

describe("match on a Result", () => {
  test("runs the Ok handler with the value", () => {
    expect(describeResult(ok(42))).toBe("got 42");
  });

  test("runs the Err handler with the error", () => {
    expect(describeResult(err(new FileNotFound("a.md")))).toBe("missing a.md");
  });
});

class PermissionDenied {
  readonly _tag = "PermissionDenied";
  constructor(readonly path: string) {}
}

type ReadError = FileNotFound | PermissionDenied;

describe("match on an error union", () => {
  const explain = (error: ReadError): string =>
    match(error, {
      FileNotFound: ({ path }) => `${path} does not exist`,
      PermissionDenied: ({ path }) => `${path} is not readable`,
    });

  test("dispatches on _tag", () => {
    expect(explain(new FileNotFound("a.md"))).toBe("a.md does not exist");
    expect(explain(new PermissionDenied("b.md"))).toBe("b.md is not readable");
  });

  test("rejects a missing case at compile time", () => {
    const partial = (error: ReadError): string =>
      // @ts-expect-error PermissionDenied is not handled
      match(error, { FileNotFound: () => "missing" });
    expect(partial(new FileNotFound("a.md"))).toBe("missing");
  });

  test("panics on a value whose _tag has no handler", () => {
    // A value from outside the type system: typed FileNotFound, tagged "Unknown" at runtime.
    const impostor: ReadError = Object.assign(new FileNotFound("x"), { _tag: "Unknown" });
    expect(() => explain(impostor)).toThrow(Panic);
  });
});

type Shape = { readonly _tag: "Square"; readonly side: number };

describe("defects", () => {
  test("panic throws a Panic carrying the message and cause", () => {
    const cause = new Error("root");
    expect(() => panic("invariant broken", cause)).toThrow(
      expect.objectContaining({ name: "Panic", message: "invariant broken", cause }),
    );
  });

  test("unreachable panics and names the impossible value", () => {
    const area = (shape: Shape): number => {
      switch (shape._tag) {
        case "Square":
          return shape.side ** 2;
        default:
          return unreachable(shape._tag);
      }
    };
    const ghost: Shape = Object.assign({ _tag: "Square", side: 1 } as const, { _tag: "Ghost" });
    expect(() => area(ghost)).toThrow(Panic);
    expect(() => area(ghost)).toThrow(/"Ghost"/);
  });
});

class InvalidJson {
  readonly _tag = "InvalidJson";
  constructor(readonly cause: unknown) {}
}

const parseJson = (text: string): Result<unknown, InvalidJson> =>
  tryCatch(
    (): unknown => JSON.parse(text),
    (cause) => new InvalidJson(cause),
  );

describe("tryCatch", () => {
  test("wraps the return value in Ok", () => {
    expect(parseJson('{"a":1}')).toEqual(ok({ a: 1 }));
  });

  test("turns a thrown exception into the mapped error", () => {
    const result = parseJson("{");
    expect(result._tag).toBe("Err");
    expect(result._tag === "Err" && result.error.cause).toBeInstanceOf(SyntaxError);
  });

  test("lets a Panic through instead of mapping it", () => {
    expect(() =>
      tryCatch(
        () => panic("bug"),
        () => "mapped",
      ),
    ).toThrow(Panic);
  });
});

class NoteUnreadable {
  readonly _tag = "NoteUnreadable";
  constructor(
    readonly note: string,
    readonly path: string,
  ) {}
}

describe("mapError", () => {
  const readNote = (result: Result<string, FileNotFound>): Result<string, NoteUnreadable> =>
    mapError(result, (error) => new NoteUnreadable("Inbox", error.path));

  test("turns the error of an Err into another", () => {
    expect(readNote(err(new FileNotFound("a.md")))).toEqual(
      err(new NoteUnreadable("Inbox", "a.md")),
    );
  });

  test("leaves an Ok as it is", () => {
    expect(readNote(ok("text"))).toEqual(ok("text"));
  });
});
