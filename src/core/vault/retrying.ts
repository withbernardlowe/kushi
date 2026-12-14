import type { AsyncResult } from "../../lib/result/index.ts";

/**
 * Makes `attempt` up to `tries` times while it fails with ChangedOutside:
 * for steps that can be made again on the file as it is now (a move, a
 * mechanical rewrite), so a file changed outside meanwhile needs no
 * conflict copy. `attempt` is told whether it is a try again, to read the
 * file anew. Resolves to the last attempt's result.
 */
export const retryingChangedOutside = async <T, E extends { readonly _tag: string }>(
  tries: number,
  attempt: (again: boolean) => AsyncResult<T, E>,
  again = false,
): AsyncResult<T, E> => {
  const result = await attempt(again);
  if (result._tag === "Ok" || result.error._tag !== "ChangedOutside" || tries <= 1) return result;
  return retryingChangedOutside(tries - 1, attempt, true);
};
