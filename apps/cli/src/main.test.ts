// The `kushi` executable as a process of its own, bundled as npm gets it:
// what only shows there, as when it ends.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import { access, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import {
  type AddressInfo,
  createServer as createTcpServer,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { fromPromise, panic } from "@kushi/core/lib/result/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/memory-server.ts";
import { nodeStore } from "./store.ts";
import { createHttpServer } from "./testing.ts";

let bundled = "";
let kushi = "";
beforeAll(async () => {
  bundled = await mkdtemp(join(tmpdir(), "kushi-main-"));
  kushi = join(bundled, "kushi.mjs");
  await build({
    entryPoints: [join(import.meta.dirname, "main.ts")],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    outfile: kushi,
  });
});
afterAll(() => rm(bundled, { recursive: true, force: true }));

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).toReversed()) await clean();
});

const listening = async (server: Server): Promise<number> => {
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanups.push(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  const address: AddressInfo | string | null = server.address();
  return typeof address === "object" && address !== null ? address.port : panic("a port");
};

const bodyOf = async (request: IncomingMessage): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  await once(request, "end");
  return chunks.length === 0 ? undefined : new Uint8Array(Buffer.concat(chunks));
};

/** A server with a vault, a folder bound to it, and the user's settings in `config` of a temporary folder. */
const world = async (config: string) => {
  const root = await mkdtemp(join(tmpdir(), "kushi-main-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "vault");
  const configDir = join(root, config);
  await mkdir(folder);

  const vault = createMemoryServerVault({ files: { "a.md": "one" } });
  const server = createHttpServer(vault);
  const http = createServer((request, response) => {
    void (async () => {
      const body = await bodyOf(request);
      // Nobody can follow the vault here: it is tried again and again.
      if (request.url?.includes("/live") === true) {
        response.writeHead(503).end();
        return;
      }
      const ifMatch = request.headers["if-match"];
      const answer = await server.fetch(`http://127.0.0.1${request.url}`, {
        method: request.method === "PUT" || request.method === "POST" ? request.method : "GET",
        headers: ifMatch === undefined ? {} : { "If-Match": ifMatch },
        ...(body === undefined
          ? {}
          : { body: request.method === "POST" ? new TextDecoder().decode(body) : body }),
      });
      const json: unknown = await answer.json();
      const headers = Object.fromEntries(
        ["Kushi-Version", "Kushi-Hash"].flatMap((name) => {
          const value = answer.headers.get(name);
          return value === null ? [] : [[name, value]];
        }),
      );
      response.writeHead(answer.status, headers);
      response.end(json instanceof Uint8Array ? json : JSON.stringify(json));
    })();
  });
  const origin = `http://127.0.0.1:${await listening(http)}`;
  const store = nodeStore(configDir);
  await store.saveTokens(origin, { accessToken: "token-1" });
  await store.saveBinding(folder, { server: origin, vault: "vault-1" });

  const start = (args: readonly string[], nodeArgs: readonly string[] = []) => {
    const child = spawn(process.execPath, [...nodeArgs, kushi, ...args], {
      cwd: folder,
      env: { ...process.env, KUSHI_CONFIG_DIR: configDir, NODE_OPTIONS: "" },
    });
    cleanups.push(() => child.kill("SIGKILL"));
    const said = { out: "", err: "" };
    child.stdout.on("data", (text) => (said.out += String(text)));
    child.stderr.on("data", (text) => (said.err += String(text)));
    const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      child.on("close", (code, signal) => resolve({ code, signal }));
    });
    return { child, said, ended };
  };
  return { folder, configDir, server, vault, start };
};

// Windows has no SIGINT to send to another process.
test.skipIf(process.platform === "win32")(
  "Ctrl-C ends --watch soon, though connecting to send what it recorded never comes to an end",
  async () => {
    const { configDir, start } = await world("config");
    // It takes connections and says nothing, so that one over TLS is never made.
    const silent = await listening(createTcpServer());
    const lost = `const fetch = globalThis.fetch;
      globalThis.fetch = (url, init) =>
        fetch(/(diagnostics|path-key)$/.test(url) ? "https://127.0.0.1:${silent}/" : url, init);`;
    const { child, said, ended } = start(
      ["sync", "--watch"],
      ["--import", `data:text/javascript,${encodeURIComponent(lost)}`],
    );
    await expect.poll(() => said.out, { timeout: 10_000 }).toContain("已同步");

    const at = performance.now();
    child.kill("SIGINT");

    expect(await ended).toEqual({ code: 0, signal: null });
    // Connecting is given up only after ten seconds.
    expect(performance.now() - at).toBeLessThan(5_000);
    expect(said).toEqual({ out: "已同步：下載 1 個\n", err: "" });
    // What was not sent waits for the next command.
    expect(await readdir(join(configDir, "diagnostics", "events"))).not.toEqual([]);
  },
  30_000,
);

test("with the settings in the synced folder nothing is recorded, so none of it is synced", async () => {
  const { configDir, server, vault, start } = await world("vault/settings");

  for (let run = 0; run < 2; run += 1) {
    const { said, ended } = start(["sync"]);
    expect(await ended).toEqual({ code: 0, signal: null });
    expect(said.err).toBe("");
  }

  const listing = await vault.list();
  const paths = listing._tag === "Ok" ? listing.value.entries.map((entry) => entry.path) : [];
  expect(paths).toContain("a.md");
  expect(paths.filter((path) => path.includes("diagnostics"))).toEqual([]);
  expect(server.batches).toEqual([]);
  const recorded = await fromPromise(access(join(configDir, "diagnostics")), () => "none");
  expect(recorded).toMatchObject({ error: "none" });
}, 30_000);
