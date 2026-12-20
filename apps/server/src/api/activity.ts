// The activity log (活動紀錄) as the API gives it: the vault's change log
// with who made each change named as the account calls it now (ADR 0016).
import type { ActivityActor, ActivityEntry, ActivityPage } from "@kushi/core/sync/protocol.ts";
import { keyOfActor } from "../access/access.ts";
import { accounts } from "../auth/session.ts";
import type { Env } from "../env.ts";
import { accountGrants, deviceName } from "../oauth/grants.ts";
import { oauthHelpers } from "../oauth/provider.ts";
import type { LoggedActivity } from "../vault/vault-object.ts";

/** The provider's helpers, here only to list the account's grants. */
const grantsOf = async (origin: string, env: Env, accountId: string) =>
  accountGrants(
    env,
    oauthHelpers(origin, env, async () => new Response(null, { status: 404 })),
    accountId,
  );

/**
 * The page of `logged` entries of a vault of `accountId`, each actor named:
 * a grant as its device, a key by its name; one that is gone, unnamed.
 */
export const namedActivity = async (
  env: Env,
  origin: string,
  accountId: string,
  logged: {
    readonly entries: readonly LoggedActivity[];
    readonly more: boolean;
    readonly problems: number;
  },
): Promise<ActivityPage> => {
  const actors = new Set(logged.entries.map((entry) => entry.actor));
  const keyIds = [...actors].flatMap((actor) => keyOfActor(actor) ?? []);
  const grantIds = [...actors].filter((actor) => keyOfActor(actor) === undefined);
  const keyNames: Record<string, string> =
    keyIds.length === 0 ? {} : await accounts(env).keyNames(accountId, keyIds);
  const devices = new Map(
    grantIds.length === 0
      ? []
      : (await grantsOf(origin, env, accountId)).map((grant) => [grant.id, deviceName(grant)]),
  );
  const named = (actor: string): ActivityActor => {
    const key = keyOfActor(actor);
    const name = key === undefined ? devices.get(actor) : keyNames[key];
    const kind = key === undefined ? "device" : "integrationKey";
    return name === undefined ? { kind } : { kind, name };
  };
  const entries = logged.entries.map(({ id, at, actor, event }): ActivityEntry => ({
    id,
    at,
    actor: named(actor),
    event,
  }));
  const last = entries.at(-1);
  const { problems } = logged;
  return logged.more && last !== undefined
    ? { entries, next: last.id, problems }
    : { entries, problems };
};
