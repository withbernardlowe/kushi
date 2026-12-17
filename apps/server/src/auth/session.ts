// The sign-in session of the server's own pages (setup, sign-in, account,
// and later the OAuth consent page): a cookie on the server's own domain,
// never sent cross-site, holding a random token the account object knows.
import type { Env } from "../env.ts";
import type { Account, AccountObject, RelyingParty } from "./account-object.ts";

/** The server's one accounts object. */
export const accounts = (env: Env): DurableObjectStub<AccountObject> =>
  env.ACCOUNTS.get(env.ACCOUNTS.idFromName("accounts"));

/** Passkeys are bound to the hostname the server is reached at. */
export const relyingParty = (request: Request): RelyingParty => {
  const url = new URL(request.url);
  return { id: url.hostname, origin: url.origin };
};

// `__Host-`: only from this exact origin, over HTTPS, for every path.
const COOKIE = "__Host-kushi-session";
const SESSION_MAX_AGE_S = 7 * 24 * 60 * 60;

const sessionToken = (request: Request): string | undefined => {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === COOKIE) return value.join("=");
  }
  return undefined;
};

/**
 * The account signed in on this request's session cookie, if any. SameSite
 * is Lax, so a top-level navigation from another site (an OAuth client
 * sending the user to /authorize) still carries it.
 */
export const currentAccount = async (request: Request, env: Env): Promise<Account | undefined> => {
  const token = sessionToken(request);
  return token === undefined ? undefined : accounts(env).sessionAccount(token);
};

/** The Set-Cookie value that starts a session. */
export const sessionCookie = (token: string): string =>
  `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_S}`;

/** Ends the request's session; returns the Set-Cookie value that clears it. */
export const endSession = async (request: Request, env: Env): Promise<string> => {
  const token = sessionToken(request);
  if (token !== undefined) await accounts(env).endSession(token);
  return `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
};
