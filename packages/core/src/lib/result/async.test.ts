import { describe, expect, test } from "vitest";
import { type AsyncResult, err, fromPromise, gen, ok, Panic, panic } from "./index.ts";

class NetworkError {
  readonly _tag = "NetworkError";
  constructor(readonly cause: unknown) {}
}

class NotFound {
  readonly _tag = "NotFound";
  constructor(readonly id: string) {}
}

const download = (outcome: Promise<string>): AsyncResult<string, NetworkError> =>
  fromPromise(outcome, (cause) => new NetworkError(cause));

describe("fromPromise", () => {
  test("wraps a resolved value in Ok", async () => {
    expect(await download(Promise.resolve("body"))).toEqual(ok("body"));
  });

  test("turns a rejection into the mapped error", async () => {
    const reason = new TypeError("offline");
    expect(await download(Promise.reject(reason))).toEqual(err(new NetworkError(reason)));
  });

  test("turns a synchronous throw from a thunk into the mapped error", async () => {
    const result = await fromPromise(
      (): unknown => JSON.parse("{"),
      (cause) => new NetworkError(cause),
    );
    expect(result._tag === "Err" && result.error.cause).toBeInstanceOf(SyntaxError);
  });

  test("lets a Panic through as a rejection", async () => {
    const failing = fromPromise(
      async () => panic("bug"),
      () => "mapped",
    );
    await expect(failing).rejects.toBeInstanceOf(Panic);
  });
});

const lookup = async (id: string): AsyncResult<string, NotFound> =>
  id === "known" ? ok("Kushi") : err(new NotFound(id));

describe("gen with an async generator", () => {
  test("chains AsyncResults with `yield* await` and resolves to Ok", async () => {
    const result: AsyncResult<string, NetworkError | NotFound> = gen(async function* () {
      const id = yield* await download(Promise.resolve("known"));
      const name = yield* await lookup(id);
      return `hello ${name}`;
    });
    expect(await result).toEqual(ok("hello Kushi"));
  });

  test("stops at the first Err and skips the remaining steps", async () => {
    const visited: string[] = [];
    const result = gen(async function* () {
      visited.push("lookup");
      const name = yield* await lookup("ghost");
      visited.push("download");
      return yield* await download(Promise.resolve(name));
    });
    expect(await result).toEqual(err(new NotFound("ghost")));
    expect(visited).toEqual(["lookup"]);
  });

  test("closes the generator at an Err so its finally blocks run", async () => {
    const cleanedUp: string[] = [];
    await gen(async function* () {
      try {
        return yield* await lookup("ghost");
      } finally {
        cleanedUp.push("async");
      }
    });
    expect(cleanedUp).toEqual(["async"]);
  });
});
