// The live connection (即時推送) beyond the protocol contract: how the
// WebSocket is let in. A browser cannot send a bearer token with a
// WebSocket, so the socket shows a ticket got with the token.
import { exports as worker } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { apiPaths } from "@kushi/core/sync/http-server-vault.ts";
import {
  api,
  authorize,
  createVault,
  ORIGIN,
  routeFetchToWorker,
  signedInOwner,
} from "../oauth/testing.ts";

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
});
