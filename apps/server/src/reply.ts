// JSON answers of the server's own routes (the API, the passkey routes):
// never cached, as each answers for one account at one moment.

/** The header that keeps an answer out of every cache. */
export const NO_STORE = { "Cache-Control": "no-store" } as const;

/** `body` as JSON with `status`, never cached. */
export const reply = (status: number, body: unknown, headers: HeadersInit = {}): Response => {
  const response = Response.json(body, { status, headers });
  response.headers.set("Cache-Control", "no-store");
  return response;
};
