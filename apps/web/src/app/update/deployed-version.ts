import {
  err,
  fromPromise,
  gen,
  ok,
  type AsyncResult,
  type Result,
} from "@kushi/core/lib/result/index.ts";
import { LatestVersionUnreachable } from "./updater.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const okResponse = (response: Response): Result<Response, LatestVersionUnreachable> =>
  response.ok ? ok(response) : err(new LatestVersionUnreachable(response.status));

/** The short hash in version.json's `{ "commit": "<full sha>" }`. */
const shortCommitIn = (body: unknown): Result<string, LatestVersionUnreachable> => {
  const commit = isRecord(body) ? body["commit"] : undefined;
  return typeof commit === "string" && commit !== ""
    ? ok(commit.slice(0, 7))
    : err(new LatestVersionUnreachable(body));
};

/**
 * Short hash of the deployed build, from the version.json that vite.config.ts
 * writes. Bypasses every cache, so it tells the truth even when the service
 * worker is stuck on an old version.
 */
export const fetchDeployedCommit = (): AsyncResult<string, LatestVersionUnreachable> =>
  gen(async function* () {
    const fetched = yield* await fromPromise(
      () => fetch("/version.json", { cache: "no-store" }),
      (cause) => new LatestVersionUnreachable(cause),
    );
    const response = yield* okResponse(fetched);
    const body: unknown = yield* await fromPromise(
      () => response.json(),
      (cause) => new LatestVersionUnreachable(cause),
    );
    return yield* shortCommitIn(body);
  });
