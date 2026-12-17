// The client ID metadata documents (CIMD) of Kushi's own clients. A
// document's URL is the client's ID, so any Kushi server recognizes the app
// and the CLI without registering them first. The server serves them itself,
// for its own origin: wherever a Kushi is deployed, its app's redirect URI
// is on that origin.

/** Where the Kushi app's document is, on the origin that serves the app. */
export const APP_CLIENT_PATH = "/oauth/clients/app.json";
/** Where the app gets the authorization code back: an app route, served by the app. */
export const APP_REDIRECT_PATH = "/oauth-callback";
/** Where the CLI's document is. */
export const CLI_CLIENT_PATH = "/oauth/clients/cli.json";
/**
 * The CLI's redirect URI. It listens on 127.0.0.1 on a port of its choosing;
 * the OAuth provider allows any port on a loopback address (RFC 8252 §7.3).
 */
export const CLI_REDIRECT_URI = "http://127.0.0.1/callback";

const document = (clientId: string, name: string, origin: string, redirectUri: string) => ({
  client_id: clientId,
  client_name: name,
  client_uri: origin,
  redirect_uris: [redirectUri],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  // Public clients: PKCE, no secret.
  token_endpoint_auth_method: "none",
});

/** Answers the request if it asks for one of the documents. */
export const clientDocument = (request: Request): Response | undefined => {
  if (request.method !== "GET") return undefined;
  const url = new URL(request.url);
  const body =
    url.pathname === APP_CLIENT_PATH
      ? document(
          `${url.origin}${APP_CLIENT_PATH}`,
          "Kushi",
          url.origin,
          `${url.origin}${APP_REDIRECT_PATH}`,
        )
      : url.pathname === CLI_CLIENT_PATH
        ? document(`${url.origin}${CLI_CLIENT_PATH}`, "Kushi CLI", url.origin, CLI_REDIRECT_URI)
        : undefined;
  if (body === undefined) return undefined;
  return Response.json(body, { headers: { "Cache-Control": "public, max-age=300" } });
};

const urlOf = (input: RequestInfo | URL): string =>
  input instanceof Request ? input.url : input instanceof URL ? input.href : input;

const methodOf = (input: RequestInfo | URL, init: RequestInit | undefined): string =>
  init?.method ?? (input instanceof Request ? input.method : "GET");

/**
 * `network`, except that a request for one of the documents on an origin this
 * server serves is answered here. The OAuth provider fetches a client's
 * document from its URL with the global fetch, and on a Worker Preview's
 * custom domain a fetch from the Worker to its own hostname does not reach it.
 */
export const answeringOwnDocuments =
  (network: typeof fetch, served: ReadonlySet<string>): typeof fetch =>
  async (input, init) => {
    const url = new URL(urlOf(input));
    const own = served.has(url.origin)
      ? clientDocument(new Request(url, { method: methodOf(input, init) }))
      : undefined;
    return own ?? network(input, init);
  };
