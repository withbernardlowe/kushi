import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseJsonc } from "../jsonc.ts";
import {
  accountsOf,
  codeAfterDeploy,
  codeUrl,
  deployConfig,
  type DeployState,
  type Domain,
  domainWarning,
  namespaceId,
  parseDomain,
  parseState,
  registrationCode,
  resourcesFor,
  serverOrigin,
  stateJson,
  workersPlan,
} from "./self-host.ts";

describe("parseDomain", () => {
  test("an empty answer keeps the workers.dev address", () => {
    expect(parseDomain("")).toEqual({ ok: true, domain: { kind: "workers.dev" } });
    expect(parseDomain("  workers.dev ")).toEqual({ ok: true, domain: { kind: "workers.dev" } });
  });

  test("a workers.dev hostname is the workers.dev choice, not a custom domain", () => {
    expect(parseDomain("kushi.me.workers.dev")).toEqual({
      ok: true,
      domain: { kind: "workers.dev" },
    });
  });

  test("a pasted URL becomes its lowercase hostname", () => {
    expect(parseDomain("https://Notes.Example.com/setup")).toEqual({
      ok: true,
      domain: { kind: "custom", host: "notes.example.com" },
    });
    expect(parseDomain("notes.example.com.")).toEqual({
      ok: true,
      domain: { kind: "custom", host: "notes.example.com" },
    });
  });

  test.each(["localhost", "notes.example.com:8443", "not a domain", "-x.example.com"])(
    "rejects %s, which cannot be a passkey's domain",
    (input) => {
      expect(parseDomain(input).ok).toBe(false);
    },
  );
});

const workersDev: Domain = { kind: "workers.dev" };
const custom = (host: string): Domain => ({ kind: "custom", host });

describe("codeAfterDeploy", () => {
  test("a first deploy writes the set-up-the-owner code", () => {
    expect(codeAfterDeploy({ next: workersDev, ownerRegistered: false })).toBe("setup");
  });

  test("an upgrade on the same domain writes no code once the owner exists", () => {
    expect(codeAfterDeploy({ previous: workersDev, next: workersDev, ownerRegistered: true })).toBe(
      "none",
    );
  });

  test("an upgrade before the owner registered writes the setup code again", () => {
    const domain = custom("notes.example.com");
    expect(codeAfterDeploy({ previous: domain, next: domain, ownerRegistered: false })).toBe(
      "setup",
    );
  });

  test("a new domain needs a recovery code, since the old passkeys are bound to the old one", () => {
    expect(
      codeAfterDeploy({
        previous: workersDev,
        next: custom("notes.example.com"),
        ownerRegistered: true,
      }),
    ).toBe("recovery");
  });

  test("a new domain before the owner registered still sets up the owner", () => {
    expect(
      codeAfterDeploy({
        previous: workersDev,
        next: custom("notes.example.com"),
        ownerRegistered: false,
      }),
    ).toBe("setup");
  });
});

describe("domainWarning", () => {
  test("the first time, reminds that changing the domain later means new passkeys", () => {
    expect(domainWarning(undefined, workersDev)).toMatch(/passkey/);
  });

  test("says nothing when the domain stays the same", () => {
    expect(domainWarning(custom("a.example.com"), custom("a.example.com"))).toBeUndefined();
  });

  test("a change names both domains and says clients sign in again", () => {
    const warning = domainWarning(custom("a.example.com"), custom("b.example.com"));
    expect(warning).toContain("a.example.com");
    expect(warning).toContain("b.example.com");
    expect(warning).toMatch(/重新授權/);
  });
});

describe("workersPlan", () => {
  const subscriptions = (...ratePlans: Array<{ id: string; public_name: string }>) => ({
    success: true,
    result: ratePlans.map((rate_plan) => ({ rate_plan })),
  });

  test("finds Workers Paid among the account's subscriptions", () => {
    const response = subscriptions(
      { id: "free", public_name: "Free Website" },
      { id: "workers_paid", public_name: "Workers Paid" },
    );
    expect(workersPlan(response)).toBe("paid");
  });

  test("an account with only free plans is free", () => {
    expect(workersPlan(subscriptions({ id: "free", public_name: "Free Website" }))).toBe("free");
  });

  test("a refused or unexpected answer is unknown, so the wizard asks instead", () => {
    expect(workersPlan({ success: false, errors: [{ code: 9109, message: "Unauthorized" }] })).toBe(
      "unknown",
    );
    expect(workersPlan("<html>")).toBe("unknown");
  });
});

describe("accountsOf", () => {
  test("lists the accounts wrangler whoami --json reports", () => {
    const whoami = {
      loggedIn: true,
      accounts: [
        { id: "a1", name: "Personal" },
        { id: "b2", name: "Work" },
      ],
    };
    expect(accountsOf(whoami)).toEqual([
      { id: "a1", name: "Personal" },
      { id: "b2", name: "Work" },
    ]);
  });

  test("none when not logged in", () => {
    expect(accountsOf({ loggedIn: false })).toEqual([]);
  });
});

describe("registrationCode", () => {
  test("is the random bytes in base64url, safe after # in a URL", () => {
    const bytes = new Uint8Array(16);
    bytes.set([0xfb, 0xff, 0x00, 0x10, 0x83]);
    expect(registrationCode(bytes)).toBe("-_8AEIMAAAAAAAAAAAAAAA");
  });

  test("refuses fewer than 16 random bytes", () => {
    expect(() => registrationCode(new Uint8Array(8))).toThrow("at least 16 random bytes");
  });
});

// The shape of the repo's wrangler.jsonc, with the KV namespace and R2 bucket
// bindings the OAuth and attachments tickets add.
const base = {
  $schema: "node_modules/wrangler/config-schema.json",
  name: "kushi",
  main: "./apps/server/src/index.ts",
  compatibility_date: "2026-12-10",
  assets: { directory: "./apps/web/dist", binding: "ASSETS" },
  durable_objects: { bindings: [{ name: "VAULT", class_name: "VaultObject" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["VaultObject"] }],
  kv_namespaces: [{ binding: "OAUTH_KV", id: "kushi-repo-production-id" }],
  r2_buckets: [{ binding: "ATTACHMENTS", bucket_name: "kushi-attachments" }],
  previews: {
    kv_namespaces: [{ binding: "OAUTH_KV", id: "kushi-repo-preview-id" }],
  },
  routes: [
    { pattern: "kushi.yurenju.me", custom_domain: true },
    {
      pattern: "kushi-preview.yurenju.me",
      custom_domain: true,
      enabled: false,
      previews_enabled: true,
    },
  ],
  workers_dev: false,
  preview_urls: false,
};

describe("resourcesFor", () => {
  test("names one KV namespace and one R2 bucket per binding, after the Worker", () => {
    expect(resourcesFor(base, "kushi")).toEqual([
      { kind: "kv", binding: "OAUTH_KV", name: "kushi-oauth-kv" },
      { kind: "r2", binding: "ATTACHMENTS", name: "kushi-attachments" },
    ]);
  });

  test("none when the config binds no KV or R2 yet", () => {
    expect(resourcesFor({ name: "kushi" }, "kushi")).toEqual([]);
  });
});

describe("deployConfig", () => {
  const state: DeployState = {
    accountId: "acc123",
    workerName: "my-kushi",
    domain: { kind: "workers.dev" },
    withApp: true,
    resources: { OAUTH_KV: "kv-id-1", ATTACHMENTS: "my-kushi-attachments" },
  };

  test("points the bindings at the person's own resources and drops the repo's previews and domains", () => {
    const result = deployConfig(base, state);
    expect(result).toEqual({
      ok: true,
      config: {
        $schema: "node_modules/wrangler/config-schema.json",
        name: "my-kushi",
        account_id: "acc123",
        main: "./apps/server/src/index.ts",
        compatibility_date: "2026-12-10",
        assets: { directory: "./apps/web/dist", binding: "ASSETS" },
        durable_objects: { bindings: [{ name: "VAULT", class_name: "VaultObject" }] },
        migrations: [{ tag: "v1", new_sqlite_classes: ["VaultObject"] }],
        kv_namespaces: [{ binding: "OAUTH_KV", id: "kv-id-1" }],
        r2_buckets: [{ binding: "ATTACHMENTS", bucket_name: "my-kushi-attachments" }],
        workers_dev: true,
        preview_urls: false,
      },
    });
  });

  test("server only: no static files", () => {
    const result = deployConfig(base, { ...state, withApp: false });
    expect(result.ok && "assets" in result.config).toBe(false);
    expect(result.ok).toBe(true);
  });

  test("a custom domain replaces the workers.dev address, so passkeys have one origin", () => {
    const result = deployConfig(base, {
      ...state,
      domain: { kind: "custom", host: "notes.example.com" },
    });
    expect(result.ok && result.config["routes"]).toEqual([
      { pattern: "notes.example.com", custom_domain: true },
    ]);
    expect(result.ok && result.config["workers_dev"]).toBe(false);
  });

  test("a binding without a resource of the person's own is a problem, not the repo's id", () => {
    const result = deployConfig(base, { ...state, resources: { OAUTH_KV: "kv-id-1" } });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problem).toContain("ATTACHMENTS");
  });
});

describe("the Images binding of the repo's wrangler.jsonc", () => {
  const repo = parseJsonc(readFileSync("wrangler.jsonc", "utf8"));
  const images = { binding: "IMAGES" };

  test("is in production and in previews, which inherit none", () => {
    expect(repo).toMatchObject({ images, previews: { images } });
  });

  test("reaches a server deployed before it, with nothing new to create or save", () => {
    const result = deployConfig(repo, {
      accountId: "acc123",
      workerName: "my-kushi",
      domain: { kind: "workers.dev" },
      withApp: true,
      resources: { OAUTH_KV: "kv-id-1", ATTACHMENTS: "my-kushi-attachments" },
    });

    expect(result).toMatchObject({ ok: true, config: { images } });
  });
});

describe("the automatic invocation logs, which hold the URLs of requests", () => {
  const repo = parseJsonc(readFileSync("wrangler.jsonc", "utf8"));
  const observability = {
    enabled: true,
    redact_query_string: true,
    logs: { enabled: true, invocation_logs: false },
  };

  test("are off in production and in previews, whose events say which they are from", () => {
    expect(repo).toMatchObject({
      observability,
      vars: { KUSHI_ENVIRONMENT: "production" },
      previews: { observability, vars: { KUSHI_ENVIRONMENT: "preview" } },
    });
  });

  test("are off on a server of one's own", () => {
    const result = deployConfig(repo, {
      accountId: "acc123",
      workerName: "my-kushi",
      domain: { kind: "workers.dev" },
      withApp: false,
      resources: { OAUTH_KV: "kv-id-1", ATTACHMENTS: "my-kushi-attachments" },
    });

    expect(result).toMatchObject({
      ok: true,
      config: { observability, vars: { KUSHI_ENVIRONMENT: "production" } },
    });
  });
});

describe("serverOrigin", () => {
  const output = (...targets: string[]) =>
    [
      JSON.stringify({ type: "wrangler-session", version: 1 }),
      JSON.stringify({ type: "deploy", version: 1, worker_name: "kushi", targets }),
    ].join("\n");

  test("on workers.dev, the address wrangler deploy reports", () => {
    expect(serverOrigin(output("kushi.someone.workers.dev"), { kind: "workers.dev" })).toBe(
      "https://kushi.someone.workers.dev",
    );
    expect(serverOrigin(output("https://kushi.someone.workers.dev"), { kind: "workers.dev" })).toBe(
      "https://kushi.someone.workers.dev",
    );
  });

  test("on a custom domain, that domain", () => {
    const domain: Domain = { kind: "custom", host: "notes.example.com" };
    expect(serverOrigin(output("notes.example.com (custom domain)"), domain)).toBe(
      "https://notes.example.com",
    );
  });

  test("unknown when the deploy reported no workers.dev address", () => {
    expect(serverOrigin("", { kind: "workers.dev" })).toBeUndefined();
  });
});

describe("codeUrl", () => {
  test("puts the code after #, so it stays out of the server's logs", () => {
    expect(codeUrl("https://notes.example.com", "abc_-1")).toBe(
      "https://notes.example.com/setup#abc_-1",
    );
  });
});

describe("deploy state", () => {
  const state: DeployState = {
    accountId: "acc123",
    workerName: "kushi",
    domain: { kind: "custom", host: "notes.example.com" },
    withApp: false,
    resources: { OAUTH_KV: "kv-id-1" },
  };

  test("reads back what it wrote", () => {
    expect(parseState(stateJson(state))).toEqual({ ok: true, state });
  });

  test("remembers where the server answers once it is deployed", () => {
    const deployed = { ...state, origin: "https://notes.example.com" };
    expect(parseState(stateJson(deployed))).toEqual({ ok: true, state: deployed });
  });

  test("an edited file with a bad domain is a problem", () => {
    const edited = stateJson(state).replace('"notes.example.com"', '"notes.example.com:8443"');
    expect(parseState(edited).ok).toBe(false);
  });

  test("a file that is not the state is a problem", () => {
    expect(parseState("{}").ok).toBe(false);
    expect(parseState("not json").ok).toBe(false);
  });
});

describe("namespaceId", () => {
  const list = [
    { id: "id-1", title: "other" },
    { id: "id-2", title: "kushi-oauth-kv" },
  ];

  test("finds the KV namespace with that title in `wrangler kv namespace list`", () => {
    expect(namespaceId(list, "kushi-oauth-kv")).toBe("id-2");
  });

  test("none when it does not exist yet", () => {
    expect(namespaceId(list, "kushi-missing")).toBeUndefined();
    expect(namespaceId("not a list", "kushi-oauth-kv")).toBeUndefined();
  });
});
