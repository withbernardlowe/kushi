// Appending (追加) over HTTP: `POST /api/vaults/{id}/append?path=…` adds
// text at the end of a section of a note, in one step and without a
// version; an `Idempotency-Key` makes a retry safe.
import { exports as worker } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { apiPaths } from "@kushi/core/sync/http-server-vault.ts";
import {
  api,
  authorize,
  type Browser,
  createVault,
  ORIGIN,
  routeFetchToWorker,
  signedInOwner,
} from "../oauth/testing.ts";
import { registerMcpClient } from "../mcp/testing.ts";

let owner: Browser;
let token = "";

beforeAll(async () => {
  routeFetchToWorker();
  owner = await signedInOwner();
  token = (await authorize(owner, { access: "write", vaults: "all" })).access_token;
});

beforeEach(() => {
  routeFetchToWorker();
});

/** Appends `body` to `path` in `vault` with `bearer`, with an Idempotency-Key when given. */
const append = (
  bearer: string,
  vault: string,
  path: string,
  body: unknown,
  idempotencyKey?: string,
): Promise<Response> =>
  worker.default.fetch(`${ORIGIN}${apiPaths.append(vault, path)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Kushi-Api-Version": "1",
      "Content-Type": "application/json",
      ...(idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey }),
    },
    body: JSON.stringify(body),
  });

/** The text of the note at `path`. */
const textOf = async (vault: string, path: string): Promise<string> => {
  const response = await api(token, "GET", apiPaths.file(vault, path));
  if (!response.ok) panic(`read ${path}: HTTP ${response.status}`);
  return response.text();
};

/** Writes a new note at `path` with `text`. */
const put = async (vault: string, path: string, text: string): Promise<void> => {
  const response = await worker.default.fetch(`${ORIGIN}${apiPaths.file(vault, path)}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Kushi-Api-Version": "1",
      "If-None-Match": "*",
    },
    body: text,
  });
  if (response.status !== 201) panic(`put ${path}: HTTP ${response.status}`);
};

const newVault = () => createVault(token, crypto.randomUUID());

describe("appending", () => {
  test("creates the note, and the folders above it, when there is none", async () => {
    const vault = await newVault();

    const response = await append(token, vault, "inbox/pebble.md", {
      heading: "# records",
      text: "- 09:30 hello",
    });

    expect(response.status).toBe(201);
    const body: unknown = await response.json();
    expect(body).toMatchObject({ created: true, headingAdded: true });
    expect(isRecord(body) && [typeof body["version"], typeof body["hash"]]).toEqual([
      "string",
      "string",
    ]);
    expect(await textOf(vault, "inbox/pebble.md")).toBe("# records\n- 09:30 hello\n");
    const listing: unknown = await (await api(token, "GET", apiPaths.list(vault))).json();
    expect(listing).toMatchObject({ entries: [{ kind: "folder", path: "inbox" }, {}] });
  });

  test("appends to the end of a section that is there", async () => {
    const vault = await newVault();
    await put(vault, "log.md", "# records\n- one\n\n# later\n- x\n");

    const response = await append(token, vault, "log.md", { heading: "# records", text: "- two" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(
      expect.objectContaining({ created: false, headingAdded: false }),
    );
    expect(await textOf(vault, "log.md")).toBe("# records\n- one\n- two\n\n# later\n- x\n");
  });

  test("adds a missing heading at the end of the note", async () => {
    const vault = await newVault();
    await put(vault, "log.md", "intro\n");

    const response = await append(token, vault, "log.md", { heading: "## records", text: "- a" });

    expect(await response.json()).toEqual(
      expect.objectContaining({ created: false, headingAdded: true }),
    );
    expect(await textOf(vault, "log.md")).toBe("intro\n\n## records\n- a\n");
  });

  test("appends to the end of the note without a heading", async () => {
    const vault = await newVault();
    await put(vault, "log.md", "# records\n- one\n\n# later\n- x");

    expect((await append(token, vault, "log.md", { text: "- end" })).status).toBe(200);
    expect(await textOf(vault, "log.md")).toBe("# records\n- one\n\n# later\n- x\n- end\n");
  });

  test.each([
    ["a heading that is not one", { heading: "records", text: "x" }],
    ["a heading on two lines", { heading: "# a\nb", text: "x" }],
    ["no text", { heading: "# records" }],
    ["text that is not a string", { text: 3 }],
    ["empty text", { text: "" }],
  ])("refuses %s", async (_, body) => {
    const vault = await newVault();

    const response = await append(token, vault, "log.md", body);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(expect.objectContaining({ error: "invalid_request" }));
  });

  test("refuses a path that is not a note", async () => {
    const vault = await newVault();

    const response = await append(token, vault, "photo.png", { text: "x" });

    expect(response.status).toBe(400);
  });

  test("needs the write scope", async () => {
    const vault = await newVault();
    const reader = (await authorize(owner, { access: "read", vaults: [vault] })).access_token;

    expect((await append(reader, vault, "log.md", { text: "x" })).status).toBe(403);
  });
});

describe("an Idempotency-Key", () => {
  test("makes a retry answer as the first time, without appending again", async () => {
    const vault = await newVault();
    const key = crypto.randomUUID();

    const first = await append(token, vault, "log.md", { heading: "# r", text: "- a" }, key);
    const again = await append(token, vault, "log.md", { heading: "# r", text: "- a" }, key);

    expect(again.status).toBe(first.status);
    expect(await again.json()).toEqual(await first.json());
    expect(await textOf(vault, "log.md")).toBe("# r\n- a\n");
  });

  test("another key appends again", async () => {
    const vault = await newVault();

    await append(token, vault, "log.md", { text: "- a" }, "one");
    await append(token, vault, "log.md", { text: "- a" }, "two");

    expect(await textOf(vault, "log.md")).toBe("- a\n- a\n");
  });

  test("is one credential's: another grant's same key appends", async () => {
    const vault = await newVault();
    const agent = await registerMcpClient();
    const other = (await authorize(owner, { access: "write", vaults: [vault] }, agent))
      .access_token;

    await append(token, vault, "log.md", { text: "- a" }, "same");
    const response = await append(other, vault, "log.md", { text: "- b" }, "same");

    expect(response.status).toBe(200);
    expect(await textOf(vault, "log.md")).toBe("- a\n- b\n");
  });
});

describe("a live connection", () => {
  test("is pushed what was appended", async () => {
    const vault = await newVault();
    await put(vault, "log.md", "# r\n");
    const listing: unknown = await (await api(token, "GET", apiPaths.list(vault))).json();
    const cursor =
      typeof listing === "object" && listing !== null && "cursor" in listing
        ? String(listing.cursor)
        : panic("no cursor");
    const ticketAnswer: unknown = await (
      await api(token, "POST", apiPaths.liveTicket(vault))
    ).json();
    const ticket =
      typeof ticketAnswer === "object" && ticketAnswer !== null && "ticket" in ticketAnswer
        ? String(ticketAnswer.ticket)
        : panic("no ticket");
    const socket =
      (
        await worker.default.fetch(`${ORIGIN}${apiPaths.live(vault, ticket, cursor)}`, {
          headers: { Upgrade: "websocket" },
        })
      ).webSocket ?? panic("no socket");
    const pushed = new Promise<string>((resolve) => {
      socket.addEventListener("message", (event) => resolve(String(event.data)));
    });
    socket.accept();

    const appended: unknown = await (
      await append(token, vault, "log.md", { heading: "# r", text: "- a" })
    ).json();

    const { version, hash } = isRecord(appended) ? appended : {};
    const changes: unknown = JSON.parse(await pushed);
    expect(changes).toMatchObject({
      changes: [{ type: "write", path: "log.md", version, hash, reason: "edit" }],
    });
    socket.close();
  });
});
