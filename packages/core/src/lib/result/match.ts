import { panic } from "./defect.ts";

type Tagged = { readonly _tag: string };

type Handlers<V extends Tagged, R> = {
  readonly [K in V["_tag"]]: (value: Extract<V, { readonly _tag: K }>) => R;
};

/**
 * Exhaustively handle every variant of a tagged union (a `Result`, or a union
 * of error classes). Leaving a `_tag` out is a compile error.
 */
export function match<V extends Tagged, R>(value: V, handlers: Handlers<V, R>): R;
export function match(
  value: Tagged,
  handlers: Readonly<Record<string, (value: Tagged) => unknown>>,
): unknown {
  const handler = handlers[value._tag];
  if (handler === undefined) return panic(`match: no handler for _tag "${value._tag}"`);
  return handler(value);
}
