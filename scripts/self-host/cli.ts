// `node scripts/self-host/cli.ts <command> ...`: the deploy wizard's
// (scripts/deploy-kushi.sh) way into the decisions in self-host.ts. Each
// command reads files or stdin, calls one decision, and prints the answer for
// the shell to capture. Problems go to stderr with exit code 1.
// Runs from the repo root, next to wrangler.jsonc and kushi.deploy.json.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  accountsOf,
  codeAfterDeploy,
  codeUrl,
  type DeployState,
  deployConfig,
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
import { parseJsonc } from "../jsonc.ts";

/** The wizard's answers, kept between runs; a fork commits it for the upgrade Action. */
export const STATE_FILE = "kushi.deploy.json";
/** The wrangler config made for this deploy (gitignored), next to wrangler.jsonc so its paths hold. */
export const DEPLOY_CONFIG = "wrangler.self-host.json";
const BASE_CONFIG = "wrangler.jsonc";
/** Overridable so the wizard can be tried against a fake. */
const CLOUDFLARE_API =
  process.env["KUSHI_CLOUDFLARE_API"] ?? "https://api.cloudflare.com/client/v4";

const fail: (problem: string) => never = (problem) => {
  process.stderr.write(`${problem}\n`);
  process.exit(1);
};

const stdin = (): string => readFileSync(0, "utf8");

const savedState = (): DeployState | undefined => {
  if (!existsSync(STATE_FILE)) return undefined;
  const parsed = parseState(readFileSync(STATE_FILE, "utf8"));
  return parsed.ok ? parsed.state : fail(parsed.problem);
};

const requireState = (): DeployState =>
  savedState() ?? fail(`找不到 ${STATE_FILE}：先跑一次部署精靈。`);

const domainOf = (input: string): Domain => {
  const parsed = parseDomain(input);
  return parsed.ok ? parsed.domain : fail(parsed.problem);
};

const domainText = (domain: Domain): string =>
  domain.kind === "custom" ? domain.host : "workers.dev";

const baseConfig = (): unknown => parseJsonc(readFileSync(BASE_CONFIG, "utf8"));

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/** `--key value` pairs; `--resource` may repeat. */
const options = (args: readonly string[]): Map<string, string[]> => {
  const found = new Map<string, string[]>();
  for (let i = 0; i < args.length; i += 2) {
    const key = (args[i] ?? "").replace(/^--/, "");
    found.set(key, [...(found.get(key) ?? []), args[i + 1] ?? ""]);
  }
  return found;
};

const commands: Record<string, (args: readonly string[]) => void | Promise<void>> = {
  /** stdin: `wrangler whoami --json` → one `id<TAB>name` line per account. */
  accounts: () => {
    for (const account of accountsOf(JSON.parse(stdin()))) print(`${account.id}\t${account.name}`);
  },

  /** stdin: `wrangler auth token --json`; arg: account id → paid, free or unknown. */
  plan: async ([accountId = ""]) => {
    const auth: unknown = JSON.parse(stdin());
    const token =
      typeof auth === "object" && auth !== null && "token" in auth && typeof auth.token === "string"
        ? auth.token
        : undefined;
    if (token === undefined) return print("unknown");
    const response = await fetch(
      `${CLOUDFLARE_API}/accounts/${encodeURIComponent(accountId)}/subscriptions`,
      { headers: { authorization: `Bearer ${token}` } },
    ).catch(() => undefined);
    const body: unknown = await response?.json().catch(() => undefined);
    print(workersPlan(body));
  },

  /** A field of the saved state, or nothing before the first deploy. */
  state: ([field = ""]) => {
    const state = savedState();
    if (state === undefined) return;
    const fields: Record<string, string | undefined> = {
      accountId: state.accountId,
      workerName: state.workerName,
      domain: domainText(state.domain),
      withApp: String(state.withApp),
      origin: state.origin,
    };
    const value = fields[field];
    if (value !== undefined) print(value);
  },

  /** The domain answer, normalised: `workers.dev` or the hostname. */
  domain: ([input = ""]) => print(domainText(domainOf(input))),

  /** What to tell the person about the domain, compared with the last deploy. */
  "domain-warning": ([input = ""]) => {
    const warning = domainWarning(savedState()?.domain, domainOf(input));
    if (warning !== undefined) print(warning);
  },

  /** One `kind<TAB>binding<TAB>name` line per KV namespace or R2 bucket wrangler.jsonc binds. */
  resources: ([workerName = "kushi"]) => {
    for (const resource of resourcesFor(baseConfig(), workerName)) {
      print(`${resource.kind}\t${resource.binding}\t${resource.name}`);
    }
  },

  /** stdin: `wrangler kv namespace list`; arg: title → its id, or nothing. */
  "kv-id": ([title = ""]) => {
    const id = namespaceId(JSON.parse(stdin()), title);
    if (id !== undefined) print(id);
  },

  /** Saves the answers: --account --worker --domain --with-app true|false [--resource B=v]... [--origin URL]. */
  save: (args) => {
    const given = options(args);
    const one = (key: string): string | undefined => given.get(key)?.at(-1);
    const previous = savedState();
    const resources = Object.fromEntries(
      (given.get("resource") ?? []).map((pair) => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
    );
    const origin = one("origin") ?? previous?.origin;
    const state: DeployState = {
      accountId: one("account") ?? previous?.accountId ?? fail("缺少 --account"),
      workerName: one("worker") ?? previous?.workerName ?? "kushi",
      domain: domainOf(one("domain") ?? (previous ? domainText(previous.domain) : "")),
      withApp: (one("with-app") ?? String(previous?.withApp ?? true)) === "true",
      resources: { ...previous?.resources, ...resources },
      ...(origin === undefined ? {} : { origin }),
    };
    writeFileSync(STATE_FILE, stateJson(state));
  },

  /** Writes wrangler.self-host.json from wrangler.jsonc and the saved state. */
  config: () => {
    const result = deployConfig(baseConfig(), requireState());
    if (!result.ok) fail(result.problem);
    writeFileSync(DEPLOY_CONFIG, `${JSON.stringify(result.config, null, 2)}\n`);
    print(DEPLOY_CONFIG);
  },

  /** args: previous domain (empty on a first deploy), next domain, owner registered yes|no. */
  "code-kind": ([previous = "", next = "", ownerRegistered = "no"]) =>
    print(
      codeAfterDeploy({
        ...(previous === "" ? {} : { previous: domainOf(previous) }),
        next: domainOf(next),
        ownerRegistered: ownerRegistered === "yes",
      }),
    ),

  /** A new registration code. */
  code: () => print(registrationCode(crypto.getRandomValues(new Uint8Array(32)))),

  /** arg: WRANGLER_OUTPUT_FILE_PATH of the deploy → the server's origin. */
  origin: ([outputFile = ""]) => {
    const output = existsSync(outputFile) ? readFileSync(outputFile, "utf8") : "";
    const origin = serverOrigin(output, requireState().domain);
    if (origin !== undefined) print(origin);
  },

  /** args: origin, code → the /setup#<code> URL. */
  "code-url": ([origin = "", code = ""]) => print(codeUrl(origin, code)),
};

const [name = "", ...args] = process.argv.slice(2);
const command = commands[name] ?? fail(`unknown command: ${name}`);
await command(args);
