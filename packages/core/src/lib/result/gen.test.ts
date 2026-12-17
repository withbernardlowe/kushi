import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { err, fail, gen, ok, type Result } from "./index.ts";

class TooSmall {
  readonly _tag = "TooSmall";
  constructor(readonly value: number) {}
}

class TooLarge {
  readonly _tag = "TooLarge";
  constructor(readonly value: number) {}
}

const atLeastZero = (n: number): Result<number, TooSmall> => (n < 0 ? err(new TooSmall(n)) : ok(n));
const atMostTen = (n: number): Result<number, TooLarge> => (n > 10 ? err(new TooLarge(n)) : ok(n));

describe("gen", () => {
  test("chains Results in a straight line and returns Ok of the final value", () => {
    const result = gen(function* () {
      const a = yield* atLeastZero(3);
      const b = yield* atMostTen(4);
      return a + b;
    });
    expect(result).toEqual(ok(7));
  });

  test("stops at the first Err and skips the remaining steps", () => {
    const visited: string[] = [];
    const result = gen(function* () {
      visited.push("first");
      yield* atLeastZero(-1);
      visited.push("second");
      return yield* atMostTen(20);
    });
    expect(result).toEqual(err(new TooSmall(-1)));
    expect(visited).toEqual(["first"]);
  });

  test("fail ends the block with its error, as a step that failed would", () => {
    const halve = (n: number): Result<number, TooSmall> =>
      gen(function* () {
        if (n % 2 !== 0) return yield* fail(new TooSmall(n));
        return n / 2;
      });
    expect(halve(4)).toEqual(ok(2));
    expect(halve(3)).toEqual(err(new TooSmall(3)));
  });

  test("closes the generator at an Err so its finally blocks run", () => {
    const cleanedUp: string[] = [];
    gen(function* () {
      try {
        return yield* atLeastZero(-1);
      } finally {
        cleanedUp.push("sync");
      }
    });
    expect(cleanedUp).toEqual(["sync"]);
  });

  test("its error type is the union of every yielded error", () => {
    const result = gen(function* () {
      const a = yield* atLeastZero(1);
      return yield* atMostTen(a);
    });
    const widened: Result<number, TooSmall | TooLarge> = result;
    // @ts-expect-error TooLarge is missing from the error type
    const narrowed: Result<number, TooSmall> = result;
    expect([widened, narrowed]).toEqual([ok(1), ok(1)]);
  });

  test("returns Ok of the sum when every step succeeds, otherwise the first Err", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: -5, max: 5 })), (numbers) => {
        const result = gen(function* () {
          let sum = 0;
          for (const n of numbers) sum += yield* atLeastZero(n);
          return sum;
        });
        const firstNegative = numbers.find((n) => n < 0);
        const expected =
          firstNegative === undefined
            ? ok(numbers.reduce((total, n) => total + n, 0))
            : err(new TooSmall(firstNegative));
        expect(result).toEqual(expected);
      }),
    );
  });
});
