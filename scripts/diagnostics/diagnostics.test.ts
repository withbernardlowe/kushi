import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, onTestFinished, test } from "vitest";
import { isRecord } from "../../packages/core/src/lib/record/index.ts";
import { type DiagnosticsFetch, runDiagnostics } from "./diagnostics.ts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TOKEN = "made-up-token-value";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const ENV = { KUSHI_LOGS_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
const COMMIT = "4b23d6c0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
const APP = "https://kushi.test";

type Fields = Readonly<Record<string, unknown>>;

const record = (value: unknown): Fields => (isRecord(value) ? value : {});
const parsed = (json: string): Fields => {
  const value: unknown = JSON.parse(json);
  return record(value);
};

const serverEvent = (id: string, at: number, fields: Fields = {}): Fields => ({
  _tag: "ServerRequest",
  id,
  at,
  source: "server",
  environment: "production",
  route: "list",
  status: 200,
  durationMs: 12,
  ...fields,
});

const appEvent = (id: string, at: number, fields: Fields = {}): Fields => ({
  _tag: "MadeUpSync",
  id,
  at,
  source: "app",
  environment: "production",
  device: "device-one",
  sentAt: at,
  receivedAt: at,
  ...fields,
});

type Row = Readonly<Record<string, unknown>> & { readonly timestamp: number };

/** One row of the API's answer, holding `source` as logged at `timestamp`. */
const row = (source: unknown, timestamp: number, id: string): Row => ({
  $metadata: { id, level: "log" },
  dataset: "cloudflare-workers",
  source,
  timestamp,
});

const rows = (events: readonly Fields[]): Row[] =>
  events.map((event, index) =>
    row(event, Number(event["receivedAt"] ?? event["at"]), `row-${index}`),
  );

/**
 * Workers Logs holding `logged`, newest first, as many at a time as asked for.
 * `count` is the lines in this answer, not in the range, as the real one has it.
 */
const workersLogs = (logged: readonly Row[]) => {
  const requests: { url: string; authorization: string | undefined; body: Fields }[] = [];
  const answer = (body: Fields): Response => {
    const { from, to } = record(body["timeframe"]);
    const events = logged
      .filter(({ timestamp }) => timestamp >= Number(from) && timestamp <= Number(to))
      .toSorted((a, b) => b.timestamp - a.timestamp)
      .slice(0, Number(body["limit"]));
    return Response.json({
      success: true,
      errors: [],
      result: { events: { count: events.length, events } },
    });
  };
  const fetch: DiagnosticsFetch = async (url, init) => {
    const body = parsed(init?.body ?? "{}");
    requests.push({ url, authorization: init?.headers?.["Authorization"], body });
    return answer(body);
  };
  return { fetch, requests };
};

const run = async (
  args: readonly string[],
  fetch: DiagnosticsFetch,
  env: Readonly<Record<string, string | undefined>> = ENV,
  files: Readonly<Record<string, string>> = {},
) => {
  let stdout = "";
  let stderr = "";
  const code = await runDiagnostics(args, {
    env,
    fetch,
    now: () => NOW,
    app: APP,
    readFile: async (path) =>
      files[path] ?? Promise.reject(new Error(`ENOENT: no such file, open '${path}'`)),
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
  });
  return { code, stdout, stderr };
};

const runOn = (args: readonly string[], events: readonly Fields[]) =>
  run(args, workersLogs(rows(events)).fetch);

/** The IDs of the events `--json` printed, in order. */
const idsOf = (stdout: string): string[] =>
  stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => String(parsed(line)["id"]));

const noFetch: DiagnosticsFetch = () => Promise.reject(new Error("nothing should be fetched"));

describe("asking Workers Logs", () => {
  test("asks for the log lines of the last hour, with the token, saving nothing", async () => {
    const logs = workersLogs([]);
    await run([], logs.fetch);
    expect(logs.requests).toHaveLength(1);
    expect(logs.requests[0]).toMatchObject({
      url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/observability/telemetry/query`,
      authorization: `Bearer ${TOKEN}`,
      body: { view: "events", dry: true, limit: 2000, timeframe: { to: NOW } },
    });
  });

  test("reads an event whether the log line came as an object, as JSON, or inside a message", async () => {
    const logs = workersLogs([
      row(serverEvent("object", NOW - 3000), NOW - 3000, "a"),
      row(JSON.stringify(serverEvent("text", NOW - 2000)), NOW - 2000, "b"),
      row({ message: JSON.stringify(serverEvent("message", NOW - 1000)) }, NOW - 1000, "c"),
      row({ message: [JSON.stringify(serverEvent("list", NOW - 500))] }, NOW - 500, "d"),
      {
        ...row("", NOW - 400, "e"),
        $metadata: { id: "e", message: JSON.stringify(serverEvent("metadata", NOW - 400)) },
      },
      row("a line that is no event", NOW - 300, "f"),
    ]);
    const { code, stdout } = await run(["--json"], logs.fetch);
    expect(code).toBe(0);
    expect(idsOf(stdout)).toEqual(["object", "text", "message", "list", "metadata"]);
  });

  test("goes on to the next page until it has everything", async () => {
    const events = Array.from({ length: 4500 }, (_, index) =>
      serverEvent(`event-${index}`, NOW - 5000 + index),
    );
    const logs = workersLogs(rows(events));
    const { stdout, stderr } = await run(["--json"], logs.fetch);
    expect(idsOf(stdout)).toEqual(events.map((event) => event["id"]));
    expect(logs.requests).toHaveLength(3);
    expect(stderr).toBe("");
  });

  test("keeps every line of those that share an ID, on one page and across two", async () => {
    // Workers Logs gives different lines the same `$metadata.id`.
    const events = Array.from({ length: 2500 }, (_, index) =>
      serverEvent(`event-${index}`, NOW - 5000 + Math.floor(index / 5)),
    );
    const logs = workersLogs(
      events.map((event, index) => row(event, Number(event["at"]), `row-${Math.floor(index / 3)}`)),
    );
    const { stdout, stderr } = await run(["--json"], logs.fetch);
    expect(new Set(idsOf(stdout))).toEqual(new Set(events.map((event) => event["id"])));
    expect(idsOf(stdout)).toHaveLength(2500);
    expect(stderr).toBe("");
  });

  test("says when it could not get everything", async () => {
    // More lines in one millisecond than an answer holds: there is no asking for the rest.
    const logs = workersLogs(
      rows(Array.from({ length: 2001 }, (_, index) => serverEvent(`e-${index}`, NOW - 5000))),
    );
    const { code, stderr } = await run(["--json"], logs.fetch);
    expect(code).toBe(0);
    expect(stderr).toContain("incomplete");
  });

  test("says when a log line of an event was cut off", async () => {
    const logs = workersLogs([row('{"_tag":"ServerRequest","id":"cu', NOW - 1000, "a")]);
    const { stderr } = await run([], logs.fetch);
    expect(stderr).toContain("1 log line");
  });
});

describe("--rows", () => {
  const rowWithUrl = {
    ...row({ message: "GET" }, NOW - 1000, "b"),
    $metadata: { id: "b", url: `https://kushi.test/api?token=${TOKEN}` },
    $workers: { event: { request: { path: "/api" } } },
  };
  const event = row(serverEvent("one", NOW - 2000), NOW - 2000, "a");

  test("prints every row of the time range whole, events or not, oldest first", async () => {
    const logs = workersLogs([
      rowWithUrl,
      event,
      row(serverEvent("before", NOW - 2 * HOUR), NOW - 2 * HOUR, "c"),
    ]);
    const { code, stdout } = await run(["--rows"], logs.fetch);
    expect(code).toBe(0);
    expect(stdout.trimEnd().split("\n").map(parsed)).toEqual([
      event,
      {
        ...rowWithUrl,
        $metadata: { id: "b", url: "https://kushi.test/api?token=[KUSHI_LOGS_TOKEN]" },
      },
    ]);
    expect(stdout).not.toContain(TOKEN);
  });

  test("goes with a time range and nothing else", async () => {
    for (const extra of [
      ["K7M-3QX"],
      ["--device", "d"],
      ["--kind", "files"],
      ["--json"],
      ["--file", "a.jsonl"],
    ]) {
      const { code, stderr } = await run(["--rows", ...extra], noFetch);
      expect(code).toBe(2);
      expect(stderr).toContain("--rows");
    }
  });
});

describe("choosing events", () => {
  const events = [
    serverEvent("old", NOW - 5 * HOUR),
    serverEvent("middle", NOW - 3 * HOUR),
    serverEvent("recent", NOW - 10 * MINUTE),
  ];

  test("by a time range, told as how long ago or as a time with its zone", async () => {
    expect(idsOf((await runOn(["--json", "--from", "4h"], events)).stdout)).toEqual([
      "middle",
      "recent",
    ]);
    const { stdout } = await runOn(
      ["--json", "--from", "2026-12-20T14:30:00+08:00", "--to", "2h"],
      events,
    );
    expect(idsOf(stdout)).toEqual(["old", "middle"]);
  });

  test("finds what happened in the range and was only sent later", async () => {
    const late = appEvent("late", NOW - 5 * HOUR, {
      sentAt: NOW - 10 * MINUTE,
      receivedAt: NOW - 10 * MINUTE,
    });
    const { stdout } = await runOn(["--json", "--from", "6h", "--to", "4h"], [late, ...events]);
    expect(new Set(idsOf(stdout))).toEqual(new Set(["late", "old"]));
  });

  test("by device: its own events, and the server's of the same operations", async () => {
    const { stdout } = await runOn(
      ["--json", "--device", "device-one"],
      [
        appEvent("mine", NOW - 1000, { operation: "op-1" }),
        serverEvent("for-mine", NOW - 1500, { operation: "op-1" }),
        appEvent("other", NOW - 1000, { operation: "op-2", device: "device-two" }),
        serverEvent("for-other", NOW - 1500, { operation: "op-2" }),
        serverEvent("nobody", NOW - 1200),
      ],
    );
    expect(idsOf(stdout)).toEqual(["for-mine", "mine"]);
  });

  test("by kind of event, or by what a request asked for, with the rest of the operation", async () => {
    const logged = [
      appEvent("sync", NOW - 1000, { operation: "op-1" }),
      serverEvent("request", NOW - 1500, { operation: "op-1", route: "files" }),
      serverEvent("alone", NOW - 1200),
    ];
    const bySync = await runOn(["--json", "--kind", "MadeUpSync"], logged);
    expect(idsOf(bySync.stdout)).toEqual(["request", "sync"]);
    const byRoute = await runOn(["--json", "--kind", "files"], logged);
    expect(idsOf(byRoute.stdout)).toEqual(["request", "sync"]);
  });

  test("names the kinds and devices there are when nothing matches", async () => {
    const { code, stdout } = await runOn(
      ["--kind", "Typo"],
      [appEvent("one", NOW - 1000), serverEvent("two", NOW - 1000)],
    );
    expect(code).toBe(0);
    expect(stdout).toContain("No events");
    expect(stdout).toContain("MadeUpSync, ServerRequest");
    expect(stdout).toContain("device-one");
  });

  test.each([
    [["--from", "yesterday"], "--from"],
    [["--from", "2026-12-20T10:00:00"], "zone"],
    [["--from", "1h", "--to", "2h"], "before"],
    [["--from", "8d"], "7 days"],
    [["--colour"], "Usage"],
    [["something"], "Usage"],
  ])("refuses %j before asking anything", async (args, message) => {
    const { code, stderr } = await run(args, noFetch);
    expect(code).toBe(2);
    expect(stderr).toContain(message);
  });
});

describe("looking up a problem marker", () => {
  const MARKED = NOW - 3 * HOUR;
  const marker = appEvent("marker", MARKED, {
    _tag: "ProblemMarker",
    code: "K7M-3QX",
    words: "剛剛同步很慢",
    vault: "vault-1",
  });
  const around = [
    appEvent("before", MARKED - 14 * MINUTE),
    appEvent("too-early", MARKED - 16 * MINUTE),
    appEvent("after", MARKED + 4 * MINUTE),
    appEvent("too-late", MARKED + 6 * MINUTE),
  ];

  test("prints what the device and the server did from 15 minutes before to 5 after", async () => {
    const { code, stdout } = await runOn(
      ["K7M-3QX", "--json"],
      [
        marker,
        ...around,
        serverEvent("for-it", MARKED - 2 * MINUTE, { operation: "op-1", vault: "vault-1" }),
        appEvent("its", MARKED - MINUTE, { operation: "op-1" }),
      ],
    );
    expect(code).toBe(0);
    expect(idsOf(stdout)).toEqual(["before", "for-it", "its", "marker", "after"]);
  });

  test("shows the person's words, and takes the code however it is typed", async () => {
    const { stdout } = await runOn(["k7m3qx"], [marker]);
    expect(stdout).toContain('ProblemMarker  code=K7M-3QX words="剛剛同步很慢"');
  });

  test("takes the server's other events of the vault, and of none, and never another device's", async () => {
    const { stdout } = await runOn(
      ["K7M-3QX", "--json"],
      [
        marker,
        serverEvent("same-vault", MARKED - 5000, { vault: "vault-1" }),
        serverEvent("no-vault", MARKED - 4000, { route: "sign-in" }),
        serverEvent("other-vault", MARKED - 3000, { vault: "vault-2" }),
        appEvent("other-device", MARKED - 2000, { device: "device-two", operation: "op-2" }),
        serverEvent("for-other", MARKED - 2500, { operation: "op-2", vault: "vault-1" }),
      ],
    );
    expect(idsOf(stdout)).toEqual(["same-vault", "no-vault", "marker"]);
  });

  test("finds one of days ago, sent only today, on a device whose clock is wrong", async () => {
    const wrong = { sentAt: NOW - 5 * HOUR - 10 * MINUTE, receivedAt: NOW - 10 * MINUTE };
    const time = NOW - 4 * 24 * HOUR;
    const { stdout } = await runOn(
      ["K7M-3QX", "--json"],
      [
        { ...marker, at: time - 5 * HOUR, ...wrong },
        appEvent("its", time - 5 * HOUR - MINUTE, wrong),
        serverEvent("then", time - 2 * MINUTE, { vault: "vault-1" }),
        serverEvent("now", NOW - MINUTE, { vault: "vault-1" }),
      ],
    );
    expect(idsOf(stdout)).toEqual(["then", "its", "marker"]);
  });

  test("says why when it is not there", async () => {
    const { code, stdout } = await runOn(["K7M-3QX"], around);
    expect(code).toBe(0);
    expect(stdout).toContain("K7M-3QX");
    expect(stdout).toContain("not have been sent yet");
    expect(stdout).toContain("7 days");
    const json = await runOn(["K7M-3QX", "--json"], around);
    expect(json.stdout).toBe("");
    expect(json.stderr).toContain("not have been sent yet");
  });

  test.each([
    [["K7M-3QX", "--from", "2h"], "--from"],
    [["K7M-3QX", "--device", "device-one"], "--device"],
    [["K7M-3QX", "K7M-3QY"], "Usage"],
    [["K0M-3QX"], "Usage"],
  ])("refuses %j before asking anything", async (args, message) => {
    const { code, stderr } = await run(args, noFetch);
    expect(code).toBe(2);
    expect(stderr).toContain(message);
  });
});

describe("putting events in order", () => {
  test("by time, those of one operation or one request together, each once", async () => {
    const { stdout } = await runOn(
      ["--json"],
      [
        appEvent("sync", NOW - 1000, { operation: "op-1" }),
        serverEvent("between", NOW - 3000, { operation: "op-2" }),
        serverEvent("first", NOW - 4000, { operation: "op-1" }),
        serverEvent("answered", NOW - 2500, { operation: "op-3", request: "request-1" }),
        appEvent("asked", NOW - 2400, { request: "request-1" }),
        appEvent("sync", NOW - 1000, { operation: "op-1" }),
      ],
    );
    expect(idsOf(stdout)).toEqual(["first", "sync", "between", "answered", "asked"]);
  });

  test("corrects a device whose clock is wrong", async () => {
    const slow = { sentAt: NOW - 2 * HOUR, receivedAt: NOW };
    const { stdout } = await runOn(
      [],
      [
        serverEvent("server", NOW - 5000, { operation: "op-1" }),
        appEvent("app", NOW - 2 * HOUR - 4000, { ...slow, operation: "op-1" }),
      ],
    );
    expect(stdout).toMatch(/11:59:55\.000Z.*ServerRequest[^]*11:59:56\.000Z.*MadeUpSync/);
  });

  test("keeps a device's own order when one batch took longer to arrive than the next", async () => {
    const { stdout } = await runOn(
      ["--json"],
      [
        appEvent("first", NOW - 9000, { sentAt: NOW - 8000, receivedAt: NOW - 6000 }),
        appEvent("second", NOW - 8500, { sentAt: NOW - 5000, receivedAt: NOW - 4900 }),
      ],
    );
    expect(idsOf(stdout)).toEqual(["first", "second"]);
  });
});

describe("what it prints", () => {
  test("a line for each event, and a heading over an operation of several", async () => {
    const { stdout } = await runOn(
      [],
      [
        serverEvent("request", NOW - 2000, {
          operation: "op-1",
          steps: { authorize: 2, answer: 10 },
          path: { token: "f-7k3m9qx2ab", extension: "md", size: 120 },
        }),
        appEvent("sync", NOW - 1000, { operation: "op-1", durationMs: 1500, note: "two words\n" }),
      ],
    );
    expect(stdout).toContain("op-1");
    expect(stdout).toContain(
      "2026-12-20T11:59:58.000Z  server  ServerRequest  12 ms  route=list status=200 steps=authorize:2,answer:10 path=f-7k3m9qx2ab(md, 120 B)",
    );
    expect(stdout).toContain(
      '2026-12-20T11:59:59.000Z  app device-one  MadeUpSync  1500 ms  note="two words\\n"',
    );
  });

  test("--json gives the events as they were logged, unknown fields too", async () => {
    const event = appEvent("one", NOW - 1000, { sentAt: NOW, receivedAt: NOW - 1, novel: [1] });
    const { stdout } = await runOn(["--json"], [event]);
    expect(JSON.parse(stdout)).toEqual(event);
  });
});

describe("reading a diagnostic file (診斷檔)", () => {
  const PATH = "kushi-diagnostics-K7M-3QX.jsonl";
  const local = (id: string, at: number, fields: Fields = {}): Fields =>
    appEvent(id, at, { sentAt: undefined, receivedAt: undefined, ...fields });
  const EVENTS = [
    local("days-ago", NOW - 9 * 24 * HOUR),
    local("before", NOW - 10 * MINUTE, { path: { token: "f-0123456789", extension: "md" } }),
    local("marker", NOW, { _tag: "ProblemMarker", code: "K7M-3QX", words: "停了好幾秒" }),
  ];
  const fileOf = (events: readonly unknown[]) =>
    events.map((event) => `${JSON.stringify(event)}\n`).join("");
  /** Without a token, or anything that may be fetched. */
  const read = (args: readonly string[], text = fileOf(EVENTS)) =>
    run(args, noFetch, {}, { [PATH]: text });

  test("prints all of it as events from the server are, without a token", async () => {
    const { code, stdout, stderr } = await read(["--file", PATH]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    const recent = await runOn(["--from", "1d"], EVENTS.slice(1));
    expect(stdout.endsWith(recent.stdout)).toBe(true);
    expect(stdout).toContain("path=f-0123456789(md)");
    expect(idsOf((await read(["--file", PATH, "--json"])).stdout)).toEqual([
      "days-ago",
      "before",
      "marker",
    ]);
  });

  test("around its marker, or by time, device and kind, as from the server", async () => {
    const ids = async (...args: string[]) =>
      idsOf((await read(["--file", PATH, "--json", ...args])).stdout);
    expect(await ids("k7m3qx")).toEqual(["before", "marker"]);
    expect(await ids("--from", "5m")).toEqual(["marker"]);
    expect(await ids("--from", "20d", "--to", "1d")).toEqual(["days-ago"]);
    expect(await ids("--kind", "ProblemMarker")).toEqual(["marker"]);
    expect(await ids("--device", "another")).toEqual([]);
  });

  test("keeps the marker of a device whose clock is ahead", async () => {
    const ahead = fileOf([
      local("later", NOW + 3 * HOUR, { _tag: "ProblemMarker", code: "K7M-3QX" }),
    ]);
    expect(idsOf((await read(["--file", PATH, "--json"], ahead)).stdout)).toEqual(["later"]);
    expect(idsOf((await read(["--file", PATH, "--json", "K7M-3QX"], ahead)).stdout)).toEqual([
      "later",
    ]);
  });

  test("says what is missing: the marker, the file, or events in it", async () => {
    const other = await read(["--file", PATH, "AAA-AAA"]);
    expect(other.code).toBe(0);
    expect(other.stdout).toContain("No marker AAA-AAA is in this file");

    const gone = await run(["--file", "gone.jsonl"], noFetch, {});
    expect(gone.code).toBe(1);
    expect(gone.stderr).toContain("gone.jsonl");

    const wrong = await read(["--file", PATH], "# a note\n");
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain("not a diagnostic file");
  });

  test("reads the rest when a line was cut off, and says so", async () => {
    const { code, stdout, stderr } = await read(
      ["--file", PATH, "--json"],
      fileOf(EVENTS).slice(0, -20),
    );
    expect(code).toBe(0);
    expect(idsOf(stdout)).toEqual(["days-ago", "before"]);
    expect(stderr).toContain("1 line");
  });
});

describe("settings and refusals", () => {
  test("names each variable that is missing, and the document; never falls back on another token", async () => {
    const { code, stderr } = await run([], noFetch, {
      CLOUDFLARE_API_TOKEN: "made-up-deploy-token",
    });
    expect(code).toBe(1);
    expect(stderr).toContain("KUSHI_LOGS_TOKEN");
    expect(stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(stderr).toContain("docs/agents/diagnostics.md");
    expect(stderr).not.toContain("made-up-deploy-token");
  });

  test("refuses values that cannot be right, without showing them", async () => {
    const swapped = { KUSHI_LOGS_TOKEN: `${TOKEN}\n x`, CLOUDFLARE_ACCOUNT_ID: TOKEN };
    const { code, stderr } = await run([], noFetch, swapped);
    expect(code).toBe(1);
    expect(stderr).toContain("KUSHI_LOGS_TOKEN");
    expect(stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(stderr).not.toContain(TOKEN);
  });

  test.each([
    [403, 10000],
    [401, 9109],
    [400, 10000],
  ])("explains the permission it needs on %i with code %i", async (status, errorCode) => {
    const { code, stderr } = await run([], async () =>
      Response.json(
        { success: false, errors: [{ code: errorCode, message: `no: ${TOKEN}` }] },
        { status },
      ),
    );
    expect(code).toBe(1);
    expect(stderr).toContain("Workers Observability Read");
    expect(stderr).toContain("docs/agents/diagnostics.md");
    expect(stderr).not.toContain(TOKEN);
  });

  test("says how long to wait when it asked too often", async () => {
    const { code, stderr } = await run(
      [],
      async () => new Response("{}", { status: 429, headers: { "Retry-After": "42" } }),
    );
    expect(code).toBe(1);
    expect(stderr).toContain("42");
  });

  test("never prints the token, whatever comes back", async () => {
    const outputs = [
      await run([], () => Promise.reject(new TypeError(`bad header Bearer ${TOKEN}`))),
      await run([], async () => new Response(`<html>${TOKEN}`, { status: 502 })),
      await run([], async () =>
        Response.json({ success: false, errors: [{ message: TOKEN }] }, { status: 400 }),
      ),
      await runOn(["--json"], [serverEvent("a", NOW - 1, { echoed: TOKEN })]),
      await runOn([], [serverEvent("a", NOW - 1, { echoed: TOKEN })]),
    ];
    expect(outputs.map(({ code }) => code)).toEqual([1, 1, 1, 0, 0]);
    for (const { stdout, stderr } of outputs) expect(stdout + stderr).not.toContain(TOKEN);
  });
});

describe("stacks", () => {
  // Column 9 (from 1) of line 1 is line 3, column 5 of the source.
  const map = {
    version: 3,
    sources: ["../../src/app/made-up.ts"],
    names: [],
    mappings: "QAEI",
  };
  const thrown = (commit: string) =>
    appEvent("thrown", NOW - 1000, {
      commit,
      stack: [
        { source: "index-B1x2.js", line: 1, column: 9 },
        { source: "index-B1x2.js", line: 7, column: 1 },
        { source: "gone-C3y4.js", line: 1, column: 9 },
      ],
    });

  /** The app at `origin` as deployed from COMMIT: a file it does not have gives index.html. */
  const withApp = (origin: string, logged: readonly Fields[]): DiagnosticsFetch => {
    const logs = workersLogs(rows(logged));
    return async (url, init) => {
      if (url.startsWith("https://api.cloudflare.com/")) return logs.fetch(url, init);
      expect(init?.headers?.["Authorization"]).toBeUndefined();
      if (url === `${origin}/version.json`) return Response.json({ commit: COMMIT });
      if (url === `${origin}/assets/index-B1x2.js.map`) return Response.json(map);
      return new Response("<!doctype html>");
    };
  };

  test("are told as places in the source when that version is deployed", async () => {
    const { stdout } = await run([], withApp(APP, [thrown(COMMIT.slice(0, 7))]));
    expect(stdout).toContain("at apps/web/src/app/made-up.ts:3:5 (index-B1x2.js:1:9)");
    expect(stdout).toContain("at index-B1x2.js:7:1");
    expect(stdout).toContain("at gone-C3y4.js:1:9");
  });

  test("of another version stay as they are, with its commit and how to build it", async () => {
    const other = "aaaaaaa1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7";
    const { stdout } = await run([], withApp(APP, [thrown(other)]));
    expect(stdout).toContain("at index-B1x2.js:1:9");
    expect(stdout).not.toContain("made-up.ts");
    expect(stdout).toContain(`git worktree add ../kushi-aaaaaaa ${other}`);
    expect(stdout).toContain("--app http://localhost:4173");
  });

  test("are read from the app --app names", async () => {
    const local = "http://localhost:4173";
    const { stdout } = await run(["--app", `${local}/`], withApp(local, [thrown(COMMIT)]));
    expect(stdout).toContain("apps/web/src/app/made-up.ts:3:5");
  });

  test("stay as they are when the app cannot be reached", async () => {
    const logs = workersLogs(rows([thrown(COMMIT)]));
    const { code, stdout } = await run([], (url, init) =>
      url.startsWith(APP) ? Promise.reject(new TypeError("offline")) : logs.fetch(url, init),
    );
    expect(code).toBe(0);
    expect(stdout).toContain("at index-B1x2.js:1:9");
    expect(stdout).toContain(APP);
  });
});

test("runs in plain Node, without a build", () => {
  // Node cannot load every file of the packages: it only strips types.
  const cli = fileURLToPath(new URL("cli.ts", import.meta.url));
  const { status, stderr } = spawnSync(process.execPath, [cli], {
    encoding: "utf8",
    env: { ...process.env, KUSHI_LOGS_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" },
  });
  expect(stderr).toContain("KUSHI_LOGS_TOKEN is not set");
  expect(status).toBe(1);
});

test("reads a file in plain Node, from where the command was run, without a token", () => {
  const folder = mkdtempSync(join(tmpdir(), "kushi-diagnostics-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  writeFileSync(join(folder, "file.jsonl"), `${JSON.stringify(appEvent("one", NOW))}\n`);
  const cli = fileURLToPath(new URL("cli.ts", import.meta.url));
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, "--file", "file.jsonl"], {
    encoding: "utf8",
    // As pnpm runs it: at the root, telling where it was started.
    env: { ...process.env, INIT_CWD: folder, KUSHI_LOGS_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" },
  });
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  expect(stdout).toContain("MadeUpSync");
});
