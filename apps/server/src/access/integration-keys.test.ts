// Integration keys over the Worker's HTTP routes: the owner creates, lists
// and revokes them on the account page; a service uses one as a bearer token
// on the API, within its reach and with its abilities.
import { exports as worker } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  api,
  authorize,
  type Browser,
  browser,
  createVault,
  ORIGIN,
  routeFetchToWorker,
  signedInOwner,
} from "../oauth/testing.ts";
import { call, createIntegrationKey } from "./testing.ts";

let owner: Browser;
/** A token that may do anything, to set vaults up through the API. */
let ownerToken = "";

beforeAll(async () => {
  routeFetchToWorker();
  owner = await signedInOwner();
  ownerToken = (await authorize(owner, { access: "write", vaults: "all" })).access_token;
});

beforeEach(() => {
  routeFetchToWorker();
});

/** A new vault with `files` in it, written with the owner's token. */
const vaultWith = async (files: Record<string, string> = {}): Promise<string> => {
  const vault = await createVault(ownerToken, `vault-${crypto.randomUUID()}`);
  for (const [path, content] of Object.entries(files)) {
    const written = await call(
      ownerToken,
      "PUT",
      `/api/vaults/${vault}/files?path=${encodeURIComponent(path)}`,
      content,
      { "If-None-Match": "*" },
    );
    expect(written.status).toBe(201);
  }
  return vault;
};

type KeyListing = {
  keys: { id: string; name: string; vaults: unknown; abilities: string[] }[];
};

describe("managing keys on the account page", () => {
  test("a new key starts with kushi_ik_ and is shown in full only when it is created", async () => {
    const vault = await vaultWith();

    const created = await createIntegrationKey(owner, {
      name: "Pebble relay",
      vaults: [vault],
      abilities: ["read"],
    });

    expect(created.key).toMatch(/^kushi_ik_[A-Za-z0-9]{40}$/);
    expect(created.name).toBe("Pebble relay");
    const listing = await (await owner.get("/auth/integration-keys")).text();
    expect(listing).toContain(created.id);
    expect(listing).not.toContain(created.key);
    const page = await (await owner.get("/account")).text();
    expect(page).toContain("Pebble relay");
    expect(page).not.toContain(created.key);
  });

  test("the list names each key's reach and abilities", async () => {
    const vault = await vaultWith();
    const created = await createIntegrationKey(owner, {
      name: "備份",
      vaults: [vault],
      abilities: ["read", "write"],
    });

    const { keys } = await (await owner.get("/auth/integration-keys")).json<KeyListing>();

    expect(keys.find((key) => key.id === created.id)).toEqual(
      expect.objectContaining({ name: "備份", vaults: [vault], abilities: ["read", "write"] }),
    );
  });

  test("revoking a key stops it at once and takes it off the list", async () => {
    const vault = await vaultWith();
    const created = await createIntegrationKey(owner, {
      name: "臨時",
      vaults: "all",
      abilities: ["read"],
    });
    expect((await call(created.key, "GET", `/api/vaults/${vault}/list`)).status).toBe(200);

    const revoked = await owner.send(`/auth/integration-keys/${created.id}`, { method: "DELETE" });

    expect(revoked.status).toBe(200);
    expect((await call(created.key, "GET", `/api/vaults/${vault}/list`)).status).toBe(401);
    const { keys } = await (await owner.get("/auth/integration-keys")).json<KeyListing>();
    expect(keys.map((key) => key.id)).not.toContain(created.id);
    expect(
      (await owner.send(`/auth/integration-keys/${created.id}`, { method: "DELETE" })).status,
    ).toBe(404);
  });

  test("a key needs a name, a vault of the account, and at least one ability", async () => {
    const vault = await vaultWith();
    const bad = [
      { name: "", vaults: [vault], abilities: ["read"] },
      { name: "x", vaults: [], abilities: ["read"] },
      { name: "x", vaults: [crypto.randomUUID()], abilities: ["read"] },
      { name: "x", vaults: [vault], abilities: [] },
      { name: "x", vaults: [vault], abilities: ["delete"] },
    ];

    for (const form of bad) {
      expect((await owner.postJson("/auth/integration-keys", form)).status).toBe(400);
    }
  });

  test("a folder or a file is the reach of a key in one vault only", async () => {
    const first = await vaultWith();
    const second = await vaultWith();
    const bad = [
      { vaults: [first, second], reach: "folder", path: "inbox" },
      { vaults: "all", reach: "file", path: "inbox/a.md" },
      { vaults: [first], reach: "file", path: "" },
      { vaults: [first], reach: "folder", path: "../inbox" },
      { vaults: [first], reach: "shelf", path: "inbox" },
    ];

    for (const form of bad) {
      const refused = await owner.postJson("/auth/integration-keys", {
        name: "narrow",
        abilities: ["append"],
        ...form,
      });
      expect(refused.status).toBe(400);
    }
    const { keys } = await (await owner.get("/auth/integration-keys")).json<KeyListing>();
    expect(keys.map((key) => key.name)).not.toContain("narrow");
  });

  test("the list names a narrowed key's folder or file", async () => {
    const vault = await vaultWith();
    const created = await createIntegrationKey(owner, {
      name: "收件匣",
      vaults: [vault],
      reach: "folder",
      path: "00-inbox",
      abilities: ["append"],
    });

    const { keys } = await (await owner.get("/auth/integration-keys")).json<KeyListing>();

    expect(keys.find((key) => key.id === created.id)).toEqual(
      expect.objectContaining({ vaults: [vault], reach: "folder", path: "00-inbox" }),
    );
  });

  test("the form suggests a vault's folders and files to the signed-in owner only", async () => {
    const vault = await vaultWith({ "00-inbox/pebble.md": "x", "b.md": "x" });

    const paths = await owner.get(`/auth/vaults/${vault}/paths`);

    expect(paths.status).toBe(200);
    expect(await paths.json()).toEqual({
      entries: [
        { path: "00-inbox", kind: "folder" },
        { path: "00-inbox/pebble.md", kind: "file" },
        { path: "b.md", kind: "file" },
      ],
    });
    expect((await owner.get(`/auth/vaults/${crypto.randomUUID()}/paths`)).status).toBe(404);
    expect((await browser().get(`/auth/vaults/${vault}/paths`)).status).toBe(401);
    expect((await api(ownerToken, "GET", `/auth/vaults/${vault}/paths`)).status).toBe(401);
  });

  test("the account page says when a key's folder or file is gone", async () => {
    const vault = await vaultWith({ "kept/a.md": "x", "gone/a.md": "x" });
    const form = { vaults: [vault], reach: "folder", abilities: ["read"] } as const;
    await createIntegrationKey(owner, { name: "kept-folder", path: "kept", ...form });
    await createIntegrationKey(owner, { name: "gone-folder", path: "gone", ...form });
    const deleted = await call(ownerToken, "DELETE", file(vault, "gone/a.md"), undefined, {
      "If-Match": await versionOf(vault, "gone/a.md"),
    });
    expect(deleted.status).toBe(204);
    expect(
      (await call(ownerToken, "DELETE", `/api/vaults/${vault}/folders?path=gone`)).status,
    ).toBe(204);

    const page = await (await owner.get("/account")).text();

    const rows = [...page.matchAll(/<li data-key-id="[^"]+">[\s\S]*?<\/li>/g)].map(
      (match) => match[0],
    );
    expect(rows.find((each) => each.includes("gone-folder"))).toContain("金鑰碰不到任何檔案");
    expect(rows.find((each) => each.includes("kept-folder"))).not.toContain("金鑰碰不到任何檔案");
  });

  /** The form's inputs named `name` on `page`, each as its tag. */
  const inputsNamed = (page: string, name: string): string[] =>
    [...page.matchAll(/<input\b[^>]*>/g)]
      .map((match) => match[0])
      .filter((tag) => tag.includes(`name="${name}"`));
  const isChecked = (tag: string | undefined): boolean => /\schecked(?:[\s=>]|$)/.test(tag ?? "");

  test("the account page fills in the form for a vault's file or folder named in its address", async () => {
    const other = await vaultWith();
    const vault = await vaultWith({ "日記/b.md": "x" });
    const query = new URLSearchParams({ vault, reach: "file", path: "日記/b.md" });

    const page = await (await owner.get(`/account?${query.toString()}`)).text();

    const vaults = inputsNamed(page, "vault");
    expect(isChecked(vaults.find((tag) => tag.includes(`value="${vault}"`)))).toBe(true);
    expect(isChecked(vaults.find((tag) => tag.includes(`value="${other}"`)))).toBe(false);
    const reaches = inputsNamed(page, "reach");
    expect(reaches.filter(isChecked)).toEqual([expect.stringContaining('value="file"')]);
    expect(inputsNamed(page, "path")).toEqual([expect.stringContaining('value="日記/b.md"')]);
    // Focus, and so the page, goes to the form: the name is what is left to fill in.
    const keyName = inputsNamed(page, "name").find((tag) =>
      tag.includes(`placeholder="例如 Pebble relay"`),
    );
    expect(keyName).toMatch(/\sautofocus/);

    const folder = new URLSearchParams({ vault, reach: "folder", path: "日記" });
    const folderPage = await (await owner.get(`/account?${folder.toString()}`)).text();
    expect(inputsNamed(folderPage, "reach").filter(isChecked)).toEqual([
      expect.stringContaining('value="folder"'),
    ]);
    expect(inputsNamed(folderPage, "path")).toEqual([expect.stringContaining('value="日記"')]);
  });

  test("the account page fills in nothing for a vault that is not the account's", async () => {
    const query = new URLSearchParams({ vault: "not-a-vault", reach: "file", path: "a.md" });

    const page = await (await owner.get(`/account?${query.toString()}`)).text();

    expect(inputsNamed(page, "vault").filter(isChecked)).toEqual([]);
    expect(inputsNamed(page, "reach").filter(isChecked)).toEqual([
      expect.stringContaining('value="vault"'),
    ]);
    expect(inputsNamed(page, "path")).toEqual([expect.not.stringContaining("value=")]);
  });

  test("a path in the address stays text in the form", async () => {
    const vault = await vaultWith();
    const path = 'a"><img src=x onerror=alert(1)>.md';
    const query = new URLSearchParams({ vault, reach: "file", path });

    const page = await (await owner.get(`/account?${query.toString()}`)).text();

    expect(page).not.toContain("<img");
    expect(inputsNamed(page, "path")).toEqual([
      expect.stringContaining('value="a&quot;&gt;&lt;img src=x onerror=alert(1)&gt;.md"'),
    ]);
  });

  test("signing in first keeps what the address fills in", async () => {
    const query = "?vault=v&reach=file&path=a.md";

    const answer = await browser().get(`/account${query}`);

    expect(answer.status).toBe(303);
    const login = new URL(answer.headers.get("Location") ?? "");
    expect(login.pathname).toBe("/login");
    expect(login.searchParams.get("next")).toBe(`/account${query}`);
  });

  test("only a signed-in browser manages keys: an OAuth token cannot", async () => {
    const created = await createIntegrationKey(owner, {
      name: "x",
      vaults: "all",
      abilities: ["read"],
    });

    expect((await browser().get("/auth/integration-keys")).status).toBe(401);
    expect((await api(ownerToken, "GET", "/auth/integration-keys")).status).toBe(401);
    const withToken = await worker.default.fetch(`${ORIGIN}/auth/integration-keys`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        Origin: ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "y", vaults: "all", abilities: ["write"] }),
    });
    expect(withToken.status).toBe(401);
    expect(
      (await call(created.key, "DELETE", `/auth/integration-keys/${created.id}`)).status,
    ).not.toBe(200);
  });
});

/** The paths `list` gave. */
const listed = async (token: string, vault: string): Promise<string[]> => {
  const response = await call(token, "GET", `/api/vaults/${vault}/list`);
  expect(response.status).toBe(200);
  const { entries } = await response.json<{ entries: { path: string }[] }>();
  return entries.map((entry) => entry.path);
};

const file = (vault: string, path: string): string =>
  `/api/vaults/${vault}/files?path=${encodeURIComponent(path)}`;

/** The current version of `path`, as the owner reads it. */
const versionOf = async (vault: string, path: string): Promise<string> =>
  (await call(ownerToken, "GET", file(vault, path))).headers.get("Kushi-Version") ?? "";

describe("using a key on the API", () => {
  test("a key with read lists its vaults, lists, searches and reads files", async () => {
    const vault = await vaultWith({ "a.md": "hello pebble", "b/c.md": "x" });
    await vaultWith();
    const { key } = await createIntegrationKey(owner, {
      name: "reader",
      vaults: [vault],
      abilities: ["read"],
    });

    const vaults = await (
      await call(key, "GET", "/api/vaults")
    ).json<{ vaults: { id: string }[] }>();
    expect(vaults.vaults.map((each) => each.id)).toEqual([vault]);
    expect(await listed(key, vault)).toEqual(["a.md", "b", "b/c.md"]);
    const search = await call(key, "GET", `/api/vaults/${vault}/search?q=pebble`);
    expect((await search.json<{ hits: { path: string }[] }>()).hits.map((hit) => hit.path)).toEqual(
      ["a.md"],
    );
    const read = await call(key, "GET", file(vault, "a.md"));
    expect(read.status).toBe(200);
    expect(await read.text()).toBe("hello pebble");
  });

  test("a key without write cannot write or delete, and hears which ability it lacks", async () => {
    const vault = await vaultWith({ "a.md": "kept" });
    const { key } = await createIntegrationKey(owner, {
      name: "reader",
      vaults: [vault],
      abilities: ["read"],
    });
    const version = await versionOf(vault, "a.md");

    const attempts = [
      await call(key, "PUT", file(vault, "a.md"), "changed", { "If-Match": version }),
      await call(key, "PUT", file(vault, "new.md"), "new", { "If-None-Match": "*" }),
      await call(key, "DELETE", file(vault, "a.md"), undefined, { "If-Match": version }),
    ];

    for (const attempt of attempts) {
      expect(attempt.status).toBe(403);
      expect(await attempt.json()).toEqual({ error: "forbidden", missing: "write" });
    }
    expect(await listed(ownerToken, vault)).toEqual(["a.md"]);
  });

  test("a key with write and no read writes and deletes, but reads nothing", async () => {
    const vault = await vaultWith({ "a.md": "old", "gone.md": "x" });
    const { key } = await createIntegrationKey(owner, {
      name: "writer",
      vaults: [vault],
      abilities: ["write"],
    });

    const created = await call(key, "PUT", file(vault, "new.md"), "new", { "If-None-Match": "*" });
    const written = await call(key, "PUT", file(vault, "a.md"), "changed", {
      "If-Match": await versionOf(vault, "a.md"),
    });
    const deleted = await call(key, "DELETE", file(vault, "gone.md"), undefined, {
      "If-Match": await versionOf(vault, "gone.md"),
    });

    expect([created.status, written.status, deleted.status]).toEqual([201, 200, 204]);
    expect(await (await call(ownerToken, "GET", file(vault, "a.md"))).text()).toBe("changed");
    expect(await listed(ownerToken, vault)).toEqual(["a.md", "new.md"]);
    for (const path of [
      file(vault, "a.md"),
      `/api/vaults/${vault}/list`,
      `/api/vaults/${vault}/search?q=x`,
    ]) {
      const refused = await call(key, "GET", path);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: "forbidden", missing: "read" });
    }
  });

  test("a key with write appends to a note; one that only reads hears it lacks append", async () => {
    const vault = await vaultWith({ "log.md": "# records\n- one\n" });
    const writer = await createIntegrationKey(owner, {
      name: "relay",
      vaults: [vault],
      abilities: ["write"],
    });
    const reader = await createIntegrationKey(owner, {
      name: "reader",
      vaults: [vault],
      abilities: ["read"],
    });
    const body = JSON.stringify({ heading: "# records", text: "- two" });
    const json = { "Content-Type": "application/json" };

    const appended = await call(
      writer.key,
      "POST",
      `/api/vaults/${vault}/append?path=log.md`,
      body,
      json,
    );
    const refused = await call(
      reader.key,
      "POST",
      `/api/vaults/${vault}/append?path=log.md`,
      body,
      json,
    );

    expect(appended.status).toBe(200);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "forbidden", missing: "append" });
    expect(await (await call(ownerToken, "GET", file(vault, "log.md"))).text()).toBe(
      "# records\n- one\n- two\n",
    );
  });

  test("a key that only appends appends, but cannot read, write or delete", async () => {
    const vault = await vaultWith({ "log.md": "# records\n- one\n" });
    const { key } = await createIntegrationKey(owner, {
      name: "relay",
      vaults: [vault],
      abilities: ["append"],
    });
    const version = await versionOf(vault, "log.md");

    const appended = await call(
      key,
      "POST",
      `/api/vaults/${vault}/append?path=log.md`,
      JSON.stringify({ heading: "# records", text: "- two" }),
      { "Content-Type": "application/json" },
    );
    expect(appended.status).toBe(200);
    for (const [attempt, missing] of [
      [await call(key, "GET", file(vault, "log.md")), "read"],
      [await call(key, "GET", `/api/vaults/${vault}/list`), "read"],
      [await call(key, "PUT", file(vault, "log.md"), "gone", { "If-Match": version }), "write"],
      [
        await call(key, "DELETE", file(vault, "log.md"), undefined, { "If-Match": version }),
        "write",
      ],
    ] as const) {
      expect(attempt.status).toBe(403);
      expect(await attempt.json()).toEqual({ error: "forbidden", missing });
    }
    expect(await (await call(ownerToken, "GET", file(vault, "log.md"))).text()).toBe(
      "# records\n- one\n- two\n",
    );
  });

  test("a vault outside the key's reach is forbidden, even one of the same account", async () => {
    const given = await vaultWith({ "a.md": "x" });
    const other = await vaultWith({ "a.md": "x" });
    const { key } = await createIntegrationKey(owner, {
      name: "one",
      vaults: [given],
      abilities: ["read", "write"],
    });

    for (const attempt of [
      await call(key, "GET", `/api/vaults/${other}/list`),
      await call(key, "GET", file(other, "a.md")),
      await call(key, "PUT", file(other, "b.md"), "x", { "If-None-Match": "*" }),
      await call(key, "GET", `/api/vaults/${crypto.randomUUID()}/list`),
    ]) {
      expect(attempt.status).toBe(403);
      expect(await attempt.json()).toEqual({ error: "forbidden" });
    }
  });

  test("a key reaching a folder reaches what is in it, at any depth, and nothing else", async () => {
    const vault = await vaultWith({
      "inbox/a.md": "pebble one",
      "inbox/deep/b.md": "pebble two",
      "inbox-old.md": "pebble three",
      "other/c.md": "pebble four",
    });
    const { key } = await createIntegrationKey(owner, {
      name: "inbox",
      vaults: [vault],
      reach: "folder",
      path: "inbox",
      abilities: ["read", "write"],
    });
    const json = { "Content-Type": "application/json" };
    const append = (path: string) =>
      call(
        key,
        "POST",
        `/api/vaults/${vault}/append?path=${encodeURIComponent(path)}`,
        JSON.stringify({ text: "- x" }),
        json,
      );

    expect(await listed(key, vault)).toEqual([
      "inbox",
      "inbox/a.md",
      "inbox/deep",
      "inbox/deep/b.md",
    ]);
    const search = await call(key, "GET", `/api/vaults/${vault}/search?q=pebble`);
    expect(
      (await search.json<{ hits: { path: string }[] }>()).hits.map((hit) => hit.path).toSorted(),
    ).toEqual(["inbox/a.md", "inbox/deep/b.md"]);
    expect((await call(key, "GET", file(vault, "inbox/deep/b.md"))).status).toBe(200);
    expect(
      (await call(key, "PUT", file(vault, "inbox/new.md"), "x", { "If-None-Match": "*" })).status,
    ).toBe(201);
    expect((await append("inbox/a.md")).status).toBe(200);
    for (const attempt of [
      await call(key, "GET", file(vault, "inbox-old.md")),
      await call(key, "GET", file(vault, "other/c.md")),
      await call(key, "PUT", file(vault, "new.md"), "x", { "If-None-Match": "*" }),
      await call(key, "DELETE", file(vault, "other/c.md"), undefined, {
        "If-Match": await versionOf(vault, "other/c.md"),
      }),
      await append("other/c.md"),
    ]) {
      expect(attempt.status).toBe(403);
      expect(await attempt.json()).toEqual({ error: "forbidden" });
    }
  });

  test("a key reaching one file that is not there yet creates it with its first append", async () => {
    const vault = await vaultWith({ "00-inbox/other.md": "pebble", "pebble.md": "pebble" });
    const { key } = await createIntegrationKey(owner, {
      name: "Pebble relay",
      vaults: [vault],
      reach: "file",
      path: "00-inbox/pebble.md",
      abilities: ["append"],
    });
    const append = (path: string) =>
      call(
        key,
        "POST",
        `/api/vaults/${vault}/append?path=${encodeURIComponent(path)}`,
        JSON.stringify({ heading: "# records", text: "- 09:30 hello" }),
        { "Content-Type": "application/json" },
      );

    const created = await append("00-inbox/pebble.md");
    const elsewhere = [await append("00-inbox/other.md"), await append("00-inbox")];

    expect(created.status).toBe(201);
    expect(await (await call(ownerToken, "GET", file(vault, "00-inbox/pebble.md"))).text()).toBe(
      "# records\n- 09:30 hello\n",
    );
    for (const attempt of elsewhere) {
      expect(attempt.status).toBe(403);
      expect(await attempt.json()).toEqual({ error: "forbidden" });
    }
  });

  test("a key reaching one file lists and finds that file alone", async () => {
    const vault = await vaultWith({ "a/b.md": "pebble", "a/c.md": "pebble" });
    const { key } = await createIntegrationKey(owner, {
      name: "one file",
      vaults: [vault],
      reach: "file",
      path: "a/b.md",
      abilities: ["read"],
    });

    const search = await call(key, "GET", `/api/vaults/${vault}/search?q=pebble`);

    expect(await listed(key, vault)).toEqual(["a/b.md"]);
    expect((await search.json<{ hits: { path: string }[] }>()).hits.map((hit) => hit.path)).toEqual(
      ["a/b.md"],
    );
    expect((await call(key, "GET", file(vault, "a/c.md"))).status).toBe(403);
  });

  test("a key reaching all vaults takes in vaults made after it", async () => {
    const { key } = await createIntegrationKey(owner, {
      name: "all",
      vaults: "all",
      abilities: ["read"],
    });
    const later = await vaultWith({ "a.md": "x" });

    expect(await listed(key, later)).toEqual(["a.md"]);
  });

  test("every other endpoint refuses a key, whatever it may do", async () => {
    const vault = await vaultWith({ "a.md": "x" });
    const { key } = await createIntegrationKey(owner, {
      name: "everything",
      vaults: "all",
      abilities: ["read", "write"],
    });
    const json = { "Content-Type": "application/json" };

    const attempts = [
      await call(key, "POST", "/api/vaults", JSON.stringify({ name: "新的" }), json),
      await call(key, "GET", `/api/vaults/${vault}/changes?cursor=0`),
      await call(key, "POST", `/api/vaults/${vault}/live`),
      await call(
        key,
        "POST",
        `/api/vaults/${vault}/notes`,
        JSON.stringify({ paths: ["a.md"] }),
        json,
      ),
      await call(
        key,
        "POST",
        `/api/vaults/${vault}/move`,
        JSON.stringify({ from: "a.md", to: "b.md", links: "keep" }),
        json,
      ),
      await call(key, "GET", `/api/vaults/${vault}/history?path=a.md`),
      await call(key, "GET", `/api/vaults/${vault}/version?path=a.md&id=1`),
      await call(key, "GET", `/api/vaults/${vault}/trash`),
      await call(key, "PUT", `/api/vaults/${vault}/folders?path=f`, undefined, {
        "If-None-Match": "*",
      }),
    ];

    for (const attempt of attempts) {
      expect(attempt.status).toBe(403);
      expect(await attempt.json()).toEqual({ error: "forbidden" });
    }
    expect(await listed(ownerToken, vault)).toEqual(["a.md"]);
  });

  test("MCP takes no integration key", async () => {
    const { key } = await createIntegrationKey(owner, {
      name: "agent",
      vaults: "all",
      abilities: ["read", "write"],
    });

    const response = await worker.default.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(response.status).toBe(403);
  });

  test("an unknown key is unauthenticated", async () => {
    const vault = await vaultWith();

    const response = await call("kushi_ik_madeup", "GET", `/api/vaults/${vault}/list`);

    expect(response.status).toBe(401);
    expect((await call("kushi_ik_madeup", "POST", "/mcp")).status).toBe(401);
  });

  test("each key's writes are a version of their own in the vault's history", async () => {
    const vault = await vaultWith({ "a.md": "one" });
    const form = { vaults: [vault], abilities: ["write"] } as const;
    const first = await createIntegrationKey(owner, { name: "first", ...form });
    const second = await createIntegrationKey(owner, { name: "second", ...form });

    // History keeps one version per writer and ten minutes: these are three writers.
    for (const [key, content] of [
      [first.key, "two"],
      [second.key, "three"],
    ] as const) {
      const written = await call(key, "PUT", file(vault, "a.md"), content, {
        "If-Match": await versionOf(vault, "a.md"),
      });
      expect(written.status).toBe(200);
    }

    const history = await call(ownerToken, "GET", `/api/vaults/${vault}/history?path=a.md`);
    const { versions } = await history.json<{ versions: unknown[] }>();
    expect(versions).toHaveLength(3);
  });

  test("the account page shows when a key was last used", async () => {
    const vault = await vaultWith();
    const created = await createIntegrationKey(owner, {
      name: "used",
      vaults: [vault],
      abilities: ["read"],
    });

    await listed(created.key, vault);

    const { keys } = await (
      await owner.get("/auth/integration-keys")
    ).json<{
      keys: { id: string; lastUsedAt: number | null }[];
    }>();
    expect(keys.find((each) => each.id === created.id)?.lastUsedAt).toEqual(expect.any(Number));
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;

type ListedKey = {
  id: string;
  name: string;
  vaults: unknown;
  abilities: string[];
  expiresAt: number | null;
  expired: boolean;
  lastUsedAt: number | null;
};

/** The key `id` as the account page's list gives it. */
const listedKey = async (id: string): Promise<ListedKey | undefined> => {
  const { keys } = await (await owner.get("/auth/integration-keys")).json<{ keys: ListedKey[] }>();
  return keys.find((key) => key.id === id);
};

describe("a key's lifetime", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a key never expires unless the owner picks a day", async () => {
    const created = await createIntegrationKey(owner, {
      name: "forever",
      vaults: "all",
      abilities: ["read"],
    });

    expect(await listedKey(created.id)).toEqual(
      expect.objectContaining({ expiresAt: null, expired: false }),
    );
  });

  test("a key that has expired is unauthenticated, and the list marks it expired", async () => {
    const vault = await vaultWith();
    const expiresAt = Date.now() + DAY_MS;
    const created = await createIntegrationKey(owner, {
      name: "臨時",
      vaults: [vault],
      abilities: ["read"],
      expiresAt,
    });
    expect((await call(created.key, "GET", `/api/vaults/${vault}/list`)).status).toBe(200);
    expect(await listedKey(created.id)).toEqual(
      expect.objectContaining({ expiresAt, expired: false }),
    );

    vi.setSystemTime(expiresAt + 1);

    expect((await call(created.key, "GET", `/api/vaults/${vault}/list`)).status).toBe(401);
    expect(await listedKey(created.id)).toEqual(
      expect.objectContaining({ expiresAt, expired: true }),
    );
    const page = await (await owner.get("/account")).text();
    expect(page).toContain("已到期");
  });

  test("a key cannot be made already expired", async () => {
    const form = { name: "x", vaults: "all", abilities: ["read"] };

    for (const expiresAt of [Date.now() - DAY_MS, "tomorrow", 1.5]) {
      expect((await owner.postJson("/auth/integration-keys", { ...form, expiresAt })).status).toBe(
        400,
      );
    }
  });

  test("each use moves the key's last use forward", async () => {
    const vault = await vaultWith();
    const created = await createIntegrationKey(owner, {
      name: "relay",
      vaults: [vault],
      abilities: ["read"],
    });
    await listed(created.key, vault);
    const first = (await listedKey(created.id))?.lastUsedAt ?? 0;

    vi.setSystemTime(Date.now() + 60 * 1000);
    await listed(created.key, vault);

    expect((await listedKey(created.id))?.lastUsedAt).toBeGreaterThan(first);
  });

  test("a refused or failed request does not count as a use", async () => {
    const vault = await vaultWith();
    const other = await vaultWith();
    const created = await createIntegrationKey(owner, {
      name: "refused",
      vaults: [vault],
      abilities: ["read"],
    });

    const refused = [
      await call(created.key, "GET", `/api/vaults/${other}/list`),
      await call(created.key, "PUT", `/api/vaults/${vault}/files?path=a.md`, "x", {
        "If-None-Match": "*",
      }),
      await call(created.key, "GET", `/api/vaults/${vault}/history?path=a.md`),
      await call(created.key, "POST", "/mcp"),
      await call(created.key, "GET", `/api/vaults/${vault}/files?path=missing.md`),
    ];

    expect(refused.map((response) => response.status)).toEqual([403, 403, 403, 403, 404]);
    expect((await listedKey(created.id))?.lastUsedAt).toBeNull();
  });

  test("an expired key is told it has expired", async () => {
    const vault = await vaultWith();
    const expiresAt = Date.now() + DAY_MS;
    const created = await createIntegrationKey(owner, {
      name: "short-lived",
      vaults: [vault],
      abilities: ["read"],
      expiresAt,
    });
    vi.setSystemTime(expiresAt + 1);

    const response = await call(created.key, "GET", `/api/vaults/${vault}/list`);

    expect(response.status).toBe(401);
    expect((await response.json<{ error_description: string }>()).error_description).toMatch(
      /expired/,
    );
  });
});

test("the account page's form offers an expiry, and each key a rename", async () => {
  const created = await createIntegrationKey(owner, {
    name: "x",
    vaults: "all",
    abilities: ["read"],
    expiresAt: Date.now() + DAY_MS,
  });

  const page = await (await owner.get("/account")).text();

  expect(page).toContain("永不過期");
  expect(page).toContain('type="date"');
  expect(page).toContain(`data-rename-key="${created.id}"`);
  expect(page).toMatch(/<time data-day datetime="[^"]+"><\/time> 到期/);
});

describe("renaming a key", () => {
  const rename = (id: string, body: unknown): Promise<Response> =>
    owner.send(`/auth/integration-keys/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  test("the list shows the new name, and the key keeps working", async () => {
    const vault = await vaultWith();
    const created = await createIntegrationKey(owner, {
      name: "relay",
      vaults: [vault],
      abilities: ["read"],
    });

    const renamed = await rename(created.id, { name: "  Pebble relay " });

    expect(renamed.status).toBe(200);
    expect(await listedKey(created.id)).toEqual(expect.objectContaining({ name: "Pebble relay" }));
    expect((await call(created.key, "GET", `/api/vaults/${vault}/list`)).status).toBe(200);
    expect(await (await owner.get("/account")).text()).toContain("Pebble relay");
  });

  test("only the name changes: no route widens a key's reach, abilities or expiry", async () => {
    const vault = await vaultWith();
    const expiresAt = Date.now() + 7 * DAY_MS;
    const created = await createIntegrationKey(owner, {
      name: "narrow",
      vaults: [vault],
      abilities: ["read"],
      expiresAt,
    });
    const widened = { vaults: "all", abilities: ["read", "write"], expiresAt: null };

    expect((await rename(created.id, { name: "wide", ...widened })).status).toBe(400);
    for (const method of ["PUT", "POST"]) {
      const attempt = await owner.send(`/auth/integration-keys/${created.id}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "wide", ...widened }),
      });
      expect(attempt.status).toBe(404);
    }

    expect(await listedKey(created.id)).toEqual(
      expect.objectContaining({ name: "narrow", vaults: [vault], abilities: ["read"], expiresAt }),
    );
  });

  test("a name must be 1 to 64 characters, and the key the account's own", async () => {
    const created = await createIntegrationKey(owner, {
      name: "x",
      vaults: "all",
      abilities: ["read"],
    });

    expect((await rename(created.id, { name: " " })).status).toBe(400);
    expect((await rename(created.id, { name: "a".repeat(65) })).status).toBe(400);
    expect((await rename(created.id, {})).status).toBe(400);
    expect((await rename(crypto.randomUUID(), { name: "y" })).status).toBe(404);
    expect(
      (await browser().send(`/auth/integration-keys/${created.id}`, { method: "PATCH" })).status,
    ).toBe(401);
    await owner.send(`/auth/integration-keys/${created.id}`, { method: "DELETE" });
    expect((await rename(created.id, { name: "y" })).status).toBe(404);
  });
});

describe("a vault's history names the keys that changed it", () => {
  type Version = { id: string; integrationKey?: { id: string; name: string } };
  const versionsOf = async (vault: string, path: string): Promise<Version[]> => {
    const history = await call(ownerToken, "GET", `/api/vaults/${vault}/history?path=${path}`);
    expect(history.status).toBe(200);
    return (await history.json<{ versions: Version[] }>()).versions;
  };

  test("a version a key wrote names it; one a grant wrote names none", async () => {
    const vault = await vaultWith({ "a.md": "one" });
    const relay = await createIntegrationKey(owner, {
      name: "Pebble relay",
      vaults: [vault],
      abilities: ["write"],
    });

    const written = await call(relay.key, "PUT", file(vault, "a.md"), "two", {
      "If-Match": await versionOf(vault, "a.md"),
    });
    expect(written.status).toBe(200);

    const [byKey, byGrant] = await versionsOf(vault, "a.md");
    expect(byKey?.integrationKey).toEqual({ id: relay.id, name: "Pebble relay" });
    expect(byGrant).not.toHaveProperty("integrationKey");
  });

  test("an append names the key, by its name now, even once revoked", async () => {
    const vault = await vaultWith();
    const relay = await createIntegrationKey(owner, {
      name: "relay",
      vaults: [vault],
      abilities: ["write"],
    });
    const appended = await call(
      relay.key,
      "POST",
      `/api/vaults/${vault}/append?path=log.md`,
      JSON.stringify({ heading: "# records", text: "- one" }),
      { "Content-Type": "application/json" },
    );
    expect(appended.status).toBe(201);

    await owner.send(`/auth/integration-keys/${relay.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Pebble relay" }),
    });
    await owner.send(`/auth/integration-keys/${relay.id}`, { method: "DELETE" });

    const [version] = await versionsOf(vault, "log.md");
    expect(version?.integrationKey).toEqual({ id: relay.id, name: "Pebble relay" });
  });
});
