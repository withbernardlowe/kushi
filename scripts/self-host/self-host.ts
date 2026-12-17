// The deploy wizard's decisions (scripts/deploy-kushi.sh, see docs/deploy.md),
// kept apart from the shell and from wrangler so they can be tested. The
// wizard reaches them through scripts/self-host/cli.ts.

/** Where the server answers, which is also what its passkeys are bound to (the RP ID). */
export type Domain =
  | { readonly kind: "workers.dev" }
  | { readonly kind: "custom"; readonly host: string };

export type Parsed<T, K extends string> =
  | ({ readonly ok: true } & { readonly [key in K]: T })
  | { readonly ok: false; readonly problem: string };

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The wizard's domain answer: empty or `workers.dev` (or any workers.dev
 * hostname) keeps the workers.dev address; anything else must be a hostname
 * of the person's own, with at least two labels and no port.
 */
export const parseDomain = (input: string): Parsed<Domain, "domain"> => {
  const trimmed = input.trim().toLowerCase();
  if (trimmed === "" || trimmed === "workers.dev" || trimmed.endsWith(".workers.dev")) {
    return { ok: true, domain: { kind: "workers.dev" } };
  }
  const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const host = (withoutScheme.split("/")[0] ?? "").replace(/\.$/, "");
  if (host.includes(":")) {
    return {
      ok: false,
      problem: `${host} 帶有連接埠；passkey 要用預設 HTTPS 連接埠上的網域`,
    };
  }
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) {
    return { ok: false, problem: `${input.trim()} 不是 notes.example.com 這樣的網域名稱` };
  }
  return { ok: true, domain: { kind: "custom", host } };
};

const label = (domain: Domain): string =>
  domain.kind === "workers.dev" ? "workers.dev 網址" : domain.host;

const sameDomain = (a: Domain, b: Domain): boolean => label(a) === label(b);

/** Which registration code goes in after a deploy, if any. */
export type CodeKind = "setup" | "recovery" | "none";

/**
 * Until the owner has registered, the "set up the owner" code still works.
 * After that, the same domain needs nothing, and a new domain needs a
 * recovery code: the passkeys are bound to the old one.
 */
export const codeAfterDeploy = (deploy: {
  readonly previous?: Domain;
  readonly next: Domain;
  readonly ownerRegistered: boolean;
}): CodeKind => {
  if (!deploy.ownerRegistered) return "setup";
  if (deploy.previous !== undefined && !sameDomain(deploy.previous, deploy.next)) return "recovery";
  return "none";
};

/** What the wizard says about the domain it was given, before deploying. */
export const domainWarning = (previous: Domain | undefined, next: Domain): string | undefined => {
  if (previous === undefined) {
    return `passkey 會綁定 ${label(next)}。之後換網域，就要走救回步驟重新註冊 passkey。`;
  }
  if (sameDomain(previous, next)) return undefined;
  return (
    `網域從 ${label(previous)} 換成 ${label(next)}：舊網域上的 passkey 在新網域不能用，` +
    "部署後要用救回碼重新註冊；Kushi app、CLI、MCP client 也都要重新授權。"
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const records = (value: unknown): readonly Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export type WorkersPlan = "paid" | "free" | "unknown";

/**
 * The account's Workers plan, from Cloudflare's `GET
 * /accounts/{id}/subscriptions`. wrangler's login may not be allowed to read
 * billing; then the answer is "unknown" and the wizard asks the person.
 */
export const workersPlan = (response: unknown): WorkersPlan => {
  if (!isRecord(response) || response["success"] !== true || !Array.isArray(response["result"])) {
    return "unknown";
  }
  const paid = records(response["result"]).some((subscription) => {
    const plan = isRecord(subscription["rate_plan"]) ? subscription["rate_plan"] : {};
    const name = `${text(plan["id"])} ${text(plan["public_name"])}`.toLowerCase();
    return /workers/.test(name) && /paid|standard|bundled|unbound/.test(name);
  });
  return paid ? "paid" : "free";
};

export type Account = { readonly id: string; readonly name: string };

/** The accounts in `wrangler whoami --json`. */
export const accountsOf = (whoami: unknown): readonly Account[] =>
  isRecord(whoami)
    ? records(whoami["accounts"]).flatMap((account) => {
        const id = text(account["id"]);
        return id === "" ? [] : [{ id, name: text(account["name"]) }];
      })
    : [];

/** A registration code: random bytes in base64url, so it fits after `#` unescaped. */
export const registrationCode = (randomBytes: Uint8Array): string => {
  if (randomBytes.length < 16) {
    throw new Error(
      `a registration code needs at least 16 random bytes, got ${randomBytes.length}`,
    );
  }
  return Buffer.from(randomBytes).toString("base64url");
};

/** JSON with comments and trailing commas, as in wrangler.jsonc. Throws on anything else. */
export const parseJsonc = (source: string): unknown => {
  let json = "";
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    if (char === '"') {
      const start = i;
      i++;
      while (i < source.length && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
      i++;
      json += source.slice(start, i);
    } else if (char === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (char === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
    } else {
      json += char;
      i++;
    }
  }
  return JSON.parse(json.replace(/,(\s*[}\]])/g, "$1"));
};

/** What the wizard saves in kushi.deploy.json between runs, and the upgrade Action reads. */
export type DeployState = {
  readonly accountId: string;
  readonly workerName: string;
  readonly domain: Domain;
  /** Whether the Worker also serves the Kushi app's static files. */
  readonly withApp: boolean;
  /** Binding name → the person's KV namespace id or R2 bucket name. */
  readonly resources: Readonly<Record<string, string>>;
  /** Where the server answered after the last deploy, for the recovery URL. */
  readonly origin?: string;
};

export type Resource = {
  readonly kind: "kv" | "r2";
  readonly binding: string;
  /** The KV namespace's title or the R2 bucket's name. */
  readonly name: string;
};

const bindingsOf = (config: Record<string, unknown>, key: string): readonly string[] =>
  records(config[key]).flatMap((binding) => {
    const name = text(binding["binding"]);
    return name === "" ? [] : [name];
  });

/**
 * The KV namespaces and R2 buckets the Worker needs, read from the bindings
 * in wrangler.jsonc so new ones are picked up on upgrade. Named after the
 * Worker; R2 bucket names allow only lowercase letters, digits and hyphens.
 */
export const resourcesFor = (config: unknown, workerName: string): readonly Resource[] => {
  if (!isRecord(config)) return [];
  const name = (binding: string) => `${workerName}-${binding.toLowerCase().replaceAll("_", "-")}`;
  return [
    ...bindingsOf(config, "kv_namespaces").map((binding) => ({
      kind: "kv" as const,
      binding,
      name: name(binding),
    })),
    ...bindingsOf(config, "r2_buckets").map((binding) => ({
      kind: "r2" as const,
      binding,
      name: name(binding),
    })),
  ];
};

export type ConfigResult =
  | { readonly ok: true; readonly config: Record<string, unknown> }
  | { readonly ok: false; readonly problem: string };

/**
 * The wrangler config for the person's own deploy, made from the repo's
 * wrangler.jsonc on every run so an upgrade brings new bindings and
 * migrations: their account, Worker name, domain and resources; no PR
 * previews; and without the app's static files when they chose server only.
 */
export const deployConfig = (base: unknown, state: DeployState): ConfigResult => {
  if (!isRecord(base)) return { ok: false, problem: "wrangler.jsonc is not an object" };
  const missing = resourcesFor(base, state.workerName).filter(
    (resource) => state.resources[resource.binding] === undefined,
  );
  if (missing.length > 0) {
    return {
      ok: false,
      problem: `還沒有建立這些 binding 的資源：${missing.map((r) => r.binding).join(", ")}`,
    };
  }
  const own = (binding: string): string => state.resources[binding] ?? "";
  const { previews: _previews, assets, routes: _routes, ...rest } = base;
  return {
    ok: true,
    config: {
      ...rest,
      name: state.workerName,
      account_id: state.accountId,
      ...(state.withApp && assets !== undefined ? { assets } : {}),
      ...("kv_namespaces" in base
        ? {
            kv_namespaces: bindingsOf(base, "kv_namespaces").map((binding) => ({
              binding,
              id: own(binding),
            })),
          }
        : {}),
      ...("r2_buckets" in base
        ? {
            r2_buckets: bindingsOf(base, "r2_buckets").map((binding) => ({
              binding,
              bucket_name: own(binding),
            })),
          }
        : {}),
      ...(state.domain.kind === "custom"
        ? { routes: [{ pattern: state.domain.host, custom_domain: true }], workers_dev: false }
        : { workers_dev: true }),
      preview_urls: false,
    },
  };
};

const parseJson = (source: string): unknown => {
  try {
    return JSON.parse(source);
  } catch {
    return undefined;
  }
};

/**
 * The server's origin after a deploy: the custom domain, or the workers.dev
 * address from the `deploy` entry wrangler writes to WRANGLER_OUTPUT_FILE_PATH.
 */
export const serverOrigin = (wranglerOutput: string, domain: Domain): string | undefined => {
  if (domain.kind === "custom") return `https://${domain.host}`;
  const targets = wranglerOutput
    .split("\n")
    .map(parseJson)
    .filter(isRecord)
    .filter((entry) => entry["type"] === "deploy")
    .flatMap((entry): readonly unknown[] =>
      Array.isArray(entry["targets"]) ? entry["targets"] : [],
    )
    .map((target) => text(target).replace(/^https:\/\//, ""));
  const host = targets.find((target) => /^[a-z0-9.-]+\.workers\.dev$/.test(target));
  return host === undefined ? undefined : `https://${host}`;
};

/** The registration page for a code: the code after `#`, so it never reaches the server's logs. */
export const codeUrl = (origin: string, code: string): string => `${origin}/setup#${code}`;

/** kushi.deploy.json's contents. */
export const stateJson = (state: DeployState): string =>
  `${JSON.stringify(
    {
      accountId: state.accountId,
      workerName: state.workerName,
      domain: state.domain.kind === "custom" ? state.domain.host : "workers.dev",
      withApp: state.withApp,
      resources: state.resources,
      ...(state.origin === undefined ? {} : { origin: state.origin }),
    },
    null,
    2,
  )}\n`;

export type StateResult =
  | { readonly ok: true; readonly state: DeployState }
  | { readonly ok: false; readonly problem: string };

/** Reads kushi.deploy.json, which a person may have edited by hand. */
export const parseState = (source: string): StateResult => {
  const json = parseJson(source);
  const problem = (what: string): StateResult => ({
    ok: false,
    problem: `kushi.deploy.json：${what}`,
  });
  if (!isRecord(json)) return problem("不是 JSON 物件");
  const { accountId, workerName, domain, withApp, resources, origin } = json;
  if (typeof accountId !== "string" || accountId === "") return problem("缺少 accountId");
  if (typeof workerName !== "string" || workerName === "") return problem("缺少 workerName");
  if (typeof withApp !== "boolean") return problem("withApp 要是 true 或 false");
  if (typeof domain !== "string") return problem("缺少 domain");
  const parsed = parseDomain(domain);
  if (!parsed.ok) return problem(parsed.problem);
  const ownResources = isRecord(resources) ? resources : {};
  const entries = Object.entries(ownResources);
  if (!entries.every(([, value]) => typeof value === "string")) {
    return problem("resources 的值要是字串");
  }
  if (origin !== undefined && typeof origin !== "string") return problem("origin 要是網址");
  return {
    ok: true,
    state: {
      accountId,
      workerName,
      domain: parsed.domain,
      withApp,
      resources: Object.fromEntries(entries.map(([key, value]) => [key, text(value)])),
      ...(origin === undefined ? {} : { origin }),
    },
  };
};

/** The id of the KV namespace titled `title` in `wrangler kv namespace list`, if it exists. */
export const namespaceId = (list: unknown, title: string): string | undefined => {
  const found = records(list).find((namespace) => namespace["title"] === title);
  const id = text(found?.["id"]);
  return id === "" ? undefined : id;
};
