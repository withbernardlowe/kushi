import { describe, expect, test } from "vitest";
import type { Fetch } from "@kushi/core/sync/http-server-vault.ts";
import { httpOpenServer } from "./http-server.ts";

const SERVER = "https://kushi.example.com";

/** A server that answers every request with HTTP `status`. */
const answering =
  (status: number): Fetch =>
  async () => ({
    status,
    headers: { get: () => null },
    arrayBuffer: async () => new ArrayBuffer(0),
    json: async () => ({ error: "forbidden" }),
  });

describe("httpOpenServer", () => {
  test("a 401 is Unauthenticated: the token is missing, expired or revoked", async () => {
    const client = httpOpenServer(answering(401))(SERVER, async () => "token");

    const listed = await client.listVaults();

    expect(listed._tag === "Err" && listed.error._tag).toBe("Unauthenticated");
  });

  test("a 403 is Forbidden: the grant does not reach it", async () => {
    const client = httpOpenServer(answering(403))(SERVER, async () => "token");

    const created = await client.createVault("筆記");

    expect(created._tag === "Err" && created.error._tag).toBe("Forbidden");
  });
});
