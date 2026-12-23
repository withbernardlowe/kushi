// The live connection (即時推送) beyond the protocol contract: how the
// WebSocket is let in. A browser cannot send a bearer token with a
// WebSocket, so the socket shows a ticket got with the token.
import { exports as worker } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { apiPaths } from "@kushi/core/sync/http-server-vault.ts";
import {
  api,
  APP,
  authorize,
  createVault,
  grantIdOf,
  ORIGIN,
  refresh,
  refreshed,
  routeFetchToWorker,
  signedInOwner,
  type Tokens,
} from "../oauth/testing.ts";
import { registerMcpClient } from "../mcp/testing.ts";

let token = "";
let owner: Awaited<ReturnType<typeof signedInOwner>>;

beforeAll(async () => {
  routeFetchToWorker();
  owner = await signedInOwner();
  token = (await authorize(owner, { access: "write", vaults: "all" })).access_token;
});

beforeEach(() => {
  routeFetchToWorker();
});

/** Asks for a ticket to `vault` with `bearer`. */
const askTicket = (bearer: string, vault: string) =>
  api(bearer, "POST", apiPaths.liveTicket(vault));

const ticketOf = async (response: Response): Promise<string> => {
  const body: unknown = await response.json();
  return typeof body === "object" && body !== null && "ticket" in body
    ? String(body.ticket)
    : panic("no ticket in the answer");
};

/** Opens the live socket of `vault` with `ticket`: the status the Worker answers. */
const connect = async (vault: string, ticket: string): Promise<number> => {
  const response = await worker.default.fetch(`${ORIGIN}${apiPaths.live(vault, ticket, "0")}`, {
    headers: { Upgrade: "websocket" },
  });
  response.webSocket?.accept();
  response.webSocket?.close();
  return response.status;
};

/** Opens the live socket of `vault` with `ticket` and keeps it open: `closed` gives its close code. */
const openUntilClosed = async (
  vault: string,
  ticket: string,
): Promise<{ closed: Promise<number> }> => {
  const response = await worker.default.fetch(`${ORIGIN}${apiPaths.live(vault, ticket, "0")}`, {
    headers: { Upgrade: "websocket" },
  });
  const socket = response.webSocket ?? panic(`no socket: ${response.status}`);
  const closed = new Promise<number>((resolve) => {
    socket.addEventListener("close", (event) => resolve(event.code));
  });
  socket.accept();
  return { closed };
};

describe("a live connection", () => {
  test("opens with a ticket got with the token, and the ticket works once", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const ticket = await ticketOf(await askTicket(token, vault));

    expect(await connect(vault, ticket)).toBe(101);
    expect(await connect(vault, ticket)).toBe(403);
  });

  test("does not open without a ticket the vault gave", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const other = await createVault(token, crypto.randomUUID());
    const ticketOfOther = await ticketOf(await askTicket(token, other));

    expect(await connect(vault, "made-up")).toBe(403);
    expect(await connect(vault, ticketOfOther)).toBe(403);
  });

  test("a ticket needs only reading, and a vault the token covers", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const other = await createVault(token, crypto.randomUUID());
    const reader = (await authorize(owner, { access: "read", vaults: [vault] })).access_token;

    expect((await askTicket(reader, vault)).status).toBe(201);
    expect((await askTicket(reader, other)).status).toBe(403);
    expect((await askTicket("not-a-token", vault)).status).toBe(401);
  });

  /** Ends `tokens`' grant the two ways a grant ends. */
  const endings: readonly (readonly [string, (tokens: Tokens) => Promise<unknown>])[] = [
    [
      "revoked on the account page",
      (tokens) => owner.send(`/auth/grants/${grantIdOf(tokens)}`, { method: "DELETE" }),
    ],
    [
      "ended by a refresh token used again",
      async (tokens) => {
        await refreshed(APP, tokens.refresh_token);
        const next = await refreshed(APP, tokens.refresh_token);
        await refreshed(APP, next.refresh_token);
        return refresh(APP, tokens.refresh_token);
      },
    ],
  ];

  test.each(endings)("closes when its grant is %s", async (_, end) => {
    const tokens = await authorize(owner, { access: "read", vaults: "all" }, APP);
    const vault = await createVault(token, crypto.randomUUID());
    const { closed } = await openUntilClosed(
      vault,
      await ticketOf(await askTicket(tokens.access_token, vault)),
    );
    const unused = await ticketOf(await askTicket(tokens.access_token, vault));

    await end(tokens);

    expect(await closed).toBe(1008);
    expect(await connect(vault, unused)).toBe(403);
  });

  test("stays open when another grant is revoked", async () => {
    const kept = await authorize(owner, { access: "read", vaults: "all" }, APP);
    const other = await authorize(
      owner,
      { access: "read", vaults: "all" },
      await registerMcpClient(),
    );
    const vault = await createVault(token, crypto.randomUUID());
    const { closed } = await openUntilClosed(
      vault,
      await ticketOf(await askTicket(kept.access_token, vault)),
    );
    let closedEarly = false;
    void closed.then(() => {
      closedEarly = true;
    });

    await owner.send(`/auth/grants/${grantIdOf(other)}`, { method: "DELETE" });
    await api(token, "GET", "/api/vaults");

    expect(closedEarly).toBe(false);
  });
});
