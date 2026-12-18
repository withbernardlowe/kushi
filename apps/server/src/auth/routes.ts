// The HTTP routes of passkeys and the account: what the setup, sign-in and
// account pages call. They answer JSON, only to the server's own origin.
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { fromPromise, match } from "@kushi/core/lib/result/index.ts";
import type { Env } from "../env.ts";
import { revokeGrant } from "../oauth/grants.ts";
import { accounts, currentAccount, endSession, relyingParty, sessionCookie } from "./session.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { reply } from "../reply.ts";
import { keyJson, parseKeyForm } from "../access/integration-keys.ts";
import { MAX_NAME_LENGTH } from "./account-object.ts";

const string = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
};

type Transport = NonNullable<RegistrationResponseJSON["response"]["transports"]>[number];
const TRANSPORTS: readonly Transport[] = [
  "ble",
  "cable",
  "hybrid",
  "internal",
  "nfc",
  "smart-card",
  "usb",
];
const isTransport = (value: unknown): value is Transport =>
  TRANSPORTS.some((transport) => transport === value);

/** A `PublicKeyCredential.toJSON()` from `navigator.credentials.create()`. */
const registrationResponse = (value: unknown): RegistrationResponseJSON | undefined => {
  if (!isRecord(value) || !isRecord(value["response"])) return undefined;
  const id = string(value, "id");
  const rawId = string(value, "rawId");
  const clientDataJSON = string(value["response"], "clientDataJSON");
  const attestationObject = string(value["response"], "attestationObject");
  const transports = value["response"]["transports"];
  if (id === undefined || rawId === undefined) return undefined;
  if (clientDataJSON === undefined || attestationObject === undefined) return undefined;
  return {
    id,
    rawId,
    type: "public-key",
    response: {
      clientDataJSON,
      attestationObject,
      ...(Array.isArray(transports) ? { transports: transports.filter(isTransport) } : {}),
    },
    clientExtensionResults: {},
  };
};

/** A `PublicKeyCredential.toJSON()` from `navigator.credentials.get()`. */
const authenticationResponse = (value: unknown): AuthenticationResponseJSON | undefined => {
  if (!isRecord(value) || !isRecord(value["response"])) return undefined;
  const response = value["response"];
  const id = string(value, "id");
  const rawId = string(value, "rawId");
  const clientDataJSON = string(response, "clientDataJSON");
  const authenticatorData = string(response, "authenticatorData");
  const signature = string(response, "signature");
  const userHandle = string(response, "userHandle");
  if (id === undefined || rawId === undefined || clientDataJSON === undefined) return undefined;
  if (authenticatorData === undefined || signature === undefined) return undefined;
  return {
    id,
    rawId,
    type: "public-key",
    response: {
      clientDataJSON,
      authenticatorData,
      signature,
      ...(userHandle === undefined ? {} : { userHandle }),
    },
    clientExtensionResults: {},
  };
};

/** WebAuthn options from the accounts object, already JSON. */
const options = (json: string): unknown => JSON.parse(json);

const problem = (status: number, error: string): Response => reply(status, { error });

const body = async (request: Request): Promise<Record<string, unknown>> => {
  const parsed = await fromPromise(
    () => request.json<unknown>(),
    () => undefined,
  );
  return parsed._tag === "Ok" && isRecord(parsed.value) ? parsed.value : {};
};

/**
 * Answers the request if it is one of the auth routes. Only same-origin
 * requests that change something are let through: the session cookie is
 * SameSite=Lax, and the Origin check closes the rest.
 */
export const authRoute = async (
  request: Request,
  env: Env,
  oauth: OAuthHelpers,
): Promise<Response | undefined> => {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/auth/")) return undefined;
  if (request.method !== "GET" && request.headers.get("Origin") !== url.origin) {
    return problem(403, "只接受這台伺服器自己頁面送來的要求。");
  }
  const rp = relyingParty(request);
  const route = `${request.method} ${url.pathname}`;

  switch (route) {
    case "POST /auth/register/options": {
      const code = string(await body(request), "code") ?? "";
      const offered = await accounts(env).registrationOptions(code, rp);
      return match(offered, {
        Options: (offer) => reply(200, { purpose: offer.purpose, options: options(offer.options) }),
        InvalidCode: () => problem(403, "這個設定網址已經用過，或不正確。"),
      });
    }
    case "POST /auth/register/verify": {
      const input = await body(request);
      const response = registrationResponse(input["response"]);
      if (response === undefined) return problem(400, "這不是 passkey 的註冊回應。");
      const registered = await accounts(env).register(string(input, "code") ?? "", response, rp);
      return match(registered, {
        SignedIn: ({ session }) => reply(200, {}, { "Set-Cookie": sessionCookie(session) }),
        InvalidCode: () => problem(403, "這個設定網址已經用過，或不正確。"),
        VerificationFailed: ({ reason }) => problem(400, `passkey 驗證失敗：${reason}`),
      });
    }
    case "POST /auth/login/options":
      return reply(200, options(await accounts(env).loginOptions(rp)));
    case "POST /auth/login/verify": {
      const response = authenticationResponse((await body(request))["response"]);
      if (response === undefined) return problem(400, "這不是 passkey 的登入回應。");
      const signedIn = await accounts(env).login(response, rp);
      return match(signedIn, {
        SignedIn: ({ session }) => reply(200, {}, { "Set-Cookie": sessionCookie(session) }),
        // 404 lets the page tell the browser the passkey is gone from the server.
        UnknownPasskey: () => problem(404, "這把 passkey 沒有註冊在這台伺服器上。"),
        VerificationFailed: ({ reason }) => problem(400, `passkey 驗證失敗：${reason}`),
      });
    }
    case "POST /auth/logout":
      return reply(200, {}, { "Set-Cookie": await endSession(request, env) });
    default:
      return signedInRoute(request, env, oauth, route);
  }
};

/** The routes that need a signed-in account. */
const signedInRoute = async (
  request: Request,
  env: Env,
  oauth: OAuthHelpers,
  route: string,
): Promise<Response> => {
  const account = await currentAccount(request, env);
  if (account === undefined) return problem(401, "請先登入。");
  const rp = relyingParty(request);
  const store = accounts(env);

  if (route === "GET /auth/account") return reply(200, await store.account(account.id));
  if (route === "POST /auth/account/name") {
    const name = string(await body(request), "name") ?? "";
    const renamed = await store.rename(account.id, name);
    return match(renamed, {
      Renamed: () => reply(200, { name: name.trim() }),
      NameTaken: () => problem(409, "這台伺服器上已經有帳號叫這個名稱。"),
      InvalidName: () => problem(400, `帳號名稱要 1 到 ${MAX_NAME_LENGTH} 個字。`),
    });
  }
  if (route === "POST /auth/passkeys/options") {
    return reply(200, options(await store.passkeyOptions(account.id, rp)));
  }
  if (route === "POST /auth/passkeys/verify") {
    const response = registrationResponse((await body(request))["response"]);
    if (response === undefined) return problem(400, "這不是 passkey 的註冊回應。");
    const added = await store.addPasskey(account.id, response, rp);
    return match(added, {
      PasskeyAdded: () => reply(200, {}),
      VerificationFailed: ({ reason }) => problem(400, `passkey 驗證失敗：${reason}`),
    });
  }
  const revoke = /^DELETE \/auth\/passkeys\/([\w-]+)$/.exec(route);
  if (revoke?.[1] !== undefined) {
    const revoked = await store.revokePasskey(account.id, revoke[1]);
    return match(revoked, {
      Revoked: () => reply(200, {}),
      NotFound: () => problem(404, "這個帳號沒有這把 passkey。"),
      LastPasskey: () => problem(409, "最後一把 passkey 不能撤銷。"),
    });
  }
  if (route === "GET /auth/integration-keys") {
    const now = Date.now();
    const keys = await store.integrationKeys(account.id);
    return reply(200, { keys: keys.map((view) => keyJson(view, now)) });
  }
  if (route === "POST /auth/integration-keys") {
    const parsed = parseKeyForm(await body(request));
    if (parsed._tag === "Err") return problem(400, parsed.error.message);
    const created = await store.createKey(account.id, parsed.value);
    return match(created, {
      Created: ({ key, view }) => reply(201, { ...keyJson(view, Date.now()), key }),
      InvalidName: () => problem(400, `整合金鑰的名稱要 1 到 ${MAX_NAME_LENGTH} 個字。`),
      UnknownVault: () => problem(400, "這個帳號沒有這個筆記庫。"),
      AlreadyExpired: () => problem(400, "到期日要在今天或之後。"),
    });
  }
  const renaming = /^PATCH \/auth\/integration-keys\/([\w-]+)$/.exec(route);
  if (renaming?.[1] !== undefined) {
    // Only the name: a key's reach, abilities and expiry stay as created.
    const { name, ...rest } = await body(request);
    if (typeof name !== "string" || Object.keys(rest).length > 0) {
      return problem(400, "整合金鑰建立之後只能改名稱。");
    }
    const renamed = await store.renameKey(account.id, renaming[1], name);
    return match(renamed, {
      Renamed: ({ view }) => reply(200, keyJson(view, Date.now())),
      InvalidName: () => problem(400, `整合金鑰的名稱要 1 到 ${MAX_NAME_LENGTH} 個字。`),
      NotFound: () => problem(404, "這個帳號沒有這把整合金鑰。"),
    });
  }
  // The folders and files of a vault, for the key form to suggest paths.
  const paths = /^GET \/auth\/vaults\/([\w-]+)\/paths$/.exec(route);
  if (paths?.[1] !== undefined) {
    const id = paths[1];
    if (!(await store.vaults(account.id)).some((vault) => vault.id === id)) {
      return problem(404, "這個帳號沒有這個筆記庫。");
    }
    const { entries } = await env.VAULT.get(env.VAULT.idFromName(id)).list();
    return reply(200, { entries: entries.map(({ path, kind }) => ({ path, kind })) });
  }
  const key = /^DELETE \/auth\/integration-keys\/([\w-]+)$/.exec(route);
  if (key?.[1] !== undefined) {
    const revoked = await store.revokeKey(account.id, key[1]);
    return match(revoked, {
      Revoked: () => reply(200, {}),
      NotFound: () => problem(404, "這個帳號沒有這把整合金鑰。"),
    });
  }
  const grant = /^DELETE \/auth\/grants\/([\w-]+)$/.exec(route);
  if (grant?.[1] !== undefined) {
    const revoked = await revokeGrant(env, oauth, account.id, grant[1]);
    return match(revoked, {
      Ok: () => reply(200, {}),
      Err: () => problem(404, "這個帳號沒有授權給這個 app。"),
    });
  }
  return problem(404, "沒有這個路徑。");
};
