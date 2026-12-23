// Where the server's diagnostic events go: Workers Logs, which keeps them for
// seven days. The server keeps no copy of its own.
import {
  createRecorder,
  type DiagnosticEvent,
  diagnosticId,
  type EventOrigin,
  hasPaths,
  type PathKey,
  type Recorder,
  type SentEvent,
  sentEvent,
} from "@kushi/core/sync/diagnostics/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { Env } from "../env.ts";

/**
 * Writes one event as one line of JSON. The only place that does, so its form
 * can change here alone. Workers Logs keeps at most 256 KB for all that one
 * request logs, and drops the rest: whoever writes many at once keeps their
 * total well below it.
 */
export const logEvent = (event: SentEvent): void => {
  // oxlint-disable-next-line no-console -- console.log is how a Worker writes to Workers Logs
  console.log(JSON.stringify(event));
};

const ENVIRONMENTS = ["production", "preview", "development"] as const;

/** Where the server's events come from. A deploy that does not say is production, without a commit. */
const serverOrigin = (env: Env): EventOrigin => ({
  source: "server",
  environment: ENVIRONMENTS.find((each) => each === env.KUSHI_ENVIRONMENT) ?? "production",
  commit: diagnosticId(env.KUSHI_COMMIT),
});

/** The keys for path tokens this Worker has asked for, by vault: a vault's never changes. */
const pathKeys = new Map<string, PathKey>();

/** The key of `vault`, one that exists; undefined when it cannot be had now. */
const pathKeyOf = async (env: Env, vault: string): Promise<PathKey | undefined> => {
  const known = pathKeys.get(vault);
  if (known !== undefined) return known;
  const key = await env.VAULT.get(env.VAULT.idFromName(vault))
    .pathKey()
    .catch(() => undefined);
  if (key !== undefined) pathKeys.set(vault, key);
  return key;
};

const write = async (env: Env, event: DiagnosticEvent): Promise<void> => {
  const key =
    event.vault !== undefined && hasPaths(event) ? await pathKeyOf(env, event.vault) : undefined;
  logEvent(sentEvent(event, key));
};

/** Records the server's own events to Workers Logs, after the answer has gone out. */
export const serverRecorder = (env: Env, ctx: Pick<ExecutionContext, "waitUntil">): Recorder =>
  createRecorder({
    clock: { now: () => Date.now(), elapsed: () => performance.now() },
    newId: () => diagnosticId(crypto.randomUUID()) ?? panic("A UUID is an ID."),
    origin: () => serverOrigin(env),
    write: (event) => ctx.waitUntil(write(env, event)),
  });
