// The `kushi` executable: runs the CLI with the real world plugged in (the
// file system, the network, the browser, the terminal).
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { runCli } from "./cli.ts";
import { standardSockets } from "@kushi/core/sync/http-server-vault.ts";
import { nodeDiagnosticStore } from "./diagnostic-store.ts";
import { createCliDiagnostics } from "./diagnostics.ts";
import { httpOpenServer } from "./http-server.ts";
import { createOAuthAuthenticator } from "./oauth.ts";
import { openNodeFolder } from "./node-folder.ts";
import { nodeStore } from "./store.ts";

/** Where Kushi keeps the user's settings and tokens on this platform. */
const configDir = (): string => {
  const env = process.env;
  const override = env["KUSHI_CONFIG_DIR"];
  if (override !== undefined && override !== "") return override;
  if (process.platform === "win32") {
    return join(env["APPDATA"] ?? join(homedir(), "AppData", "Roaming"), "kushi");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "kushi");
  }
  return join(env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "kushi");
};

const openBrowser = async (url: string): Promise<void> => {
  const [command, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", '""', url.replaceAll("&", "^&")]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  // No browser to open: the URL is printed for the user anyway.
  child.on("error", () => {});
  child.unref();
};

const choose = async (question: string, options: readonly string[]) => {
  if (!process.stdin.isTTY) return undefined;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  options.forEach((option, index) => process.stdout.write(`  ${index + 1}. ${option}\n`));
  const answer = await terminal.question(`${question}（1–${options.length}）`);
  terminal.close();
  const index = Number(answer.trim()) - 1;
  return Number.isInteger(index) && index >= 0 && index < options.length ? index : undefined;
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

const stop = new AbortController();
process.once("SIGINT", () => stop.abort());

/** Runs `run` in `ms`; a timer that does not keep the program from ending. */
const after = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms).unref();
  return () => clearTimeout(timer);
};

/** The commit this was built from, which build.ts puts here; none when run from the source. */
const commit = process.env["KUSHI_CLI_COMMIT"];

const now = () => new Date();
const fetch = globalThis.fetch.bind(globalThis);

const diagnostics = createCliDiagnostics({
  store: nodeDiagnosticStore(configDir(), { now: Date.now }),
  fetch,
  environment: commit === undefined ? "development" : "production",
  commit,
  now: Date.now,
  elapsed: () => performance.now(),
  newId: randomUUID,
  after,
  sleep,
});

process.exitCode = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  store: nodeStore(configDir()),
  diagnostics,
  openFolder: openNodeFolder,
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
  openServer: httpOpenServer(fetch, standardSockets(WebSocket)),
  auth: createOAuthAuthenticator({
    fetch,
    openBrowser,
    say: (text) => process.stderr.write(`${text}\n`),
    now,
  }),
  now,
  platform: process.platform,
  choose,
  sleep,
  signal: stop.signal,
});

// Nothing of the command itself is under way any more. What was said goes out
// first: where writing to a pipe is not done at once, exiting would cut it off.
if (diagnostics.gaveUp()) {
  await new Promise((resolve) => process.stdout.write("", resolve));
  await new Promise((resolve) => process.stderr.write("", resolve));
  process.exit();
}
