// The HTTP routes of passkeys and the account: what the setup, sign-in and
// account pages call. They answer JSON, only to the server's own origin.
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { fromPromise, match } from "@kushi/core/lib/result/index.ts";
import type { Env } from "../env.ts";
import { accounts, currentAccount, endSession, relyingParty, sessionCookie } from "./session.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

const NO_STORE = { "Cache-Control": "no-store" };

const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

/** WebAuthn options from the accounts object, already JSON. */
const options = (json: string): unknown => JSON.parse(json);

const problem = (status: number, error: string): Response => reply(status, { error });

const body = async (request: Request): Promise<Record<string, unknown>> => {
  const parsed = await fromPromise(() => request.json<unknown>(), () => undefined);
  return parsed._tag === "Ok" && isRecord(parsed.value) ? parsed.value : {};
};

/**
 * Answers the request if it is one of the auth routes. Only same-origin
 * requests that change something are let through: the session cookie is
 * SameSite=Lax, and the Origin check closes the rest.
 */
export const authRoute = async (request: Request, env: Env): Promise<Response | undefined> => {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/auth/")) return undefined;
  if (request.method !== "GET" && request.headers.get("Origin") !== url.origin) {
    return problem(403, "Requests must come from the server's own pages.");
  }
  const rp = relyingParty(request);
  const route = `${request.method} ${url.pathname}`;

  switch (route) {
    case "POST /auth/register/options": {
      const code = string(await body(request), "code") ?? "";
      const offered = await accounts(env).registrationOptions(code, rp);
      return match(offered, {
        Options: (offer) => reply(200, { purpose: offer.purpose, options: options(offer.options) }),
        InvalidCode: () => problem(403, "This setup link has been used, or is not right."),
      });
    }
    case "POST /auth/register/verify": {
      const input = await body(request);
      const response = registrationResponse(input["response"]);
      if (response === undefined) return problem(400, "Not a passkey registration.");
      const registered = await accounts(env).register(string(input, "code") ?? "", response, rp);
      return match(registered, {
        SignedIn: ({ session }) => reply(200, {}, { "Set-Cookie": sessionCookie(session) }),
        InvalidCode: () => problem(403, "This setup link has been used, or is not right."),
        VerificationFailed: ({ reason }) => problem(400, reason),
      });
    }
    case "POST /auth/login/options":
      return reply(200, options(await accounts(env).loginOptions(rp)));
    case "POST /auth/login/verify": {
      const response = authenticationResponse((await body(request))["response"]);
      if (response === undefined) return problem(400, "Not a passkey sign-in.");
      const signedIn = await accounts(env).login(response, rp);
      return match(signedIn, {
        SignedIn: ({ session }) => reply(200, {}, { "Set-Cookie": sessionCookie(session) }),
        // 404 lets the page tell the browser the passkey is gone from the server.
        UnknownPasskey: () => problem(404, "This passkey is not registered on this server."),
        VerificationFailed: ({ reason }) => problem(400, reason),
      });
    }
    case "POST /auth/logout":
      return reply(200, {}, { "Set-Cookie": await endSession(request, env) });
    default:
      return signedInRoute(request, env, route);
  }
};

/** The routes that need a signed-in account. */
const signedInRoute = async (request: Request, env: Env, route: string): Promise<Response> => {
  const account = await currentAccount(request, env);
  if (account === undefined) return problem(401, "Sign in first.");
  const rp = relyingParty(request);
  const store = accounts(env);

  if (route === "GET /auth/account") return reply(200, await store.account(account.id));
  if (route === "POST /auth/account/name") {
    const name = string(await body(request), "name") ?? "";
    const renamed = await store.rename(account.id, name);
    return match(renamed, {
      Renamed: () => reply(200, { name: name.trim() }),
      NameTaken: () => problem(409, "Another account on this server has that name."),
      InvalidName: () => problem(400, "A name is 1 to 64 characters."),
    });
  }
  if (route === "POST /auth/passkeys/options") {
    return reply(200, options(await store.passkeyOptions(account.id, rp)));
  }
  if (route === "POST /auth/passkeys/verify") {
    const response = registrationResponse((await body(request))["response"]);
    if (response === undefined) return problem(400, "Not a passkey registration.");
    const added = await store.addPasskey(account.id, response, rp);
    return match(added, {
      PasskeyAdded: () => reply(200, {}),
      VerificationFailed: ({ reason }) => problem(400, reason),
    });
  }
  const revoke = /^DELETE \/auth\/passkeys\/([\w-]+)$/.exec(route);
  if (revoke?.[1] !== undefined) {
    const revoked = await store.revokePasskey(account.id, revoke[1]);
    return match(revoked, {
      Revoked: () => reply(200, {}),
      NotFound: () => problem(404, "No such passkey on this account."),
      LastPasskey: () => problem(409, "The last passkey cannot be revoked."),
    });
  }
  return problem(404, "No such route.");
};
