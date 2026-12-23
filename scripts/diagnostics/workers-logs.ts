// Reads diagnostic events from Workers Logs, through Cloudflare's Workers
// Observability API:
// https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/
// It asks for every log line of the time range and picks the events here:
// whether Workers Logs indexes the fields of a line of JSON is not documented,
// and a filter on a field it does not index would find nothing without a word.
import { isRecord } from "../../packages/core/src/lib/record/index.ts";
import type { EventSource, TimeRange } from "./event-source.ts";
import { type LoggedEvent, readLoggedEvent } from "./logged-event.ts";
import { type DiagnosticsFetch, DOCUMENT, Problem } from "./problem.ts";

export type WorkersLogsSettings = { readonly token: string; readonly account: string };

/** How long Workers Logs keeps a line; also the longest range one query may ask for. */
export const RETENTION = 7 * 24 * 60 * 60_000;
/** The most lines one answer holds. */
const PAGE = 2000;
/** The most pages read of one range: a hundred thousand lines. */
const PAGES = 50;
/** How far the time of a line may be from the time of the event in it. */
const MARGIN = 60_000;

/** The settings in `env`, the only place they come from. Throws a `Problem` naming all that is wrong. */
export const workersLogsSettings = (
  env: Readonly<Record<string, string | undefined>>,
): WorkersLogsSettings => {
  const token = env["KUSHI_LOGS_TOKEN"]?.trim() ?? "";
  const account = env["CLOUDFLARE_ACCOUNT_ID"]?.trim() ?? "";
  const problems: string[] = [];
  if (token === "") {
    problems.push(
      "KUSHI_LOGS_TOKEN is not set: a Cloudflare API token with only Workers Observability Read.",
    );
  } else if (!/^[\x21-\x7e]+$/.test(token)) {
    problems.push("KUSHI_LOGS_TOKEN holds spaces or other characters no token has.");
  }
  if (account === "") {
    problems.push("CLOUDFLARE_ACCOUNT_ID is not set: the ID of the account Kushi is deployed in.");
  } else if (!/^[0-9a-f]{32}$/i.test(account)) {
    problems.push("CLOUDFLARE_ACCOUNT_ID is not an account ID, which is 32 hexadecimal digits.");
  }
  if (problems.length > 0) {
    throw new Problem(`${problems.join("\n")}\nHow to set them: ${DOCUMENT}`);
  }
  return { token, account };
};

const parseJson = (json: string): unknown => {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/**
 * The event in one row of an answer. Its `source` is documented as text or an
 * object, so it is looked for as either, and in the message a line of text
 * may be put under. "cut" when it began as an event and is not whole.
 */
const eventIn = (row: Readonly<Record<string, unknown>>): LoggedEvent | "cut" | undefined => {
  const { source, $metadata: metadata } = row;
  const candidates = [
    source,
    ...(isRecord(source) ? [source["message"], ...list(source["message"])] : []),
    isRecord(metadata) ? metadata["message"] : undefined,
  ];
  for (const candidate of candidates) {
    const event = readLoggedEvent(typeof candidate === "string" ? parseJson(candidate) : candidate);
    if (event !== undefined) return event;
  }
  return candidates.some((each) => typeof each === "string" && each.startsWith('{"_tag":'))
    ? "cut"
    : undefined;
};

/** Cloudflare's codes for a token that is not valid, or may not do this. */
const REFUSED_CODES: ReadonlySet<unknown> = new Set([6003, 6111, 9106, 9109, 10000, 10001]);

const refusal = (response: Response, body: unknown): Problem => {
  const errors = (isRecord(body) ? list(body["errors"]) : []).filter(isRecord);
  const { status } = response;
  if (status === 401 || status === 403 || errors.some(({ code }) => REFUSED_CODES.has(code))) {
    return new Problem(
      `Cloudflare refused the token (HTTP ${status}). KUSHI_LOGS_TOKEN has to be valid and have the permission Workers Observability Read on the account CLOUDFLARE_ACCOUNT_ID names. How to make one: ${DOCUMENT}`,
    );
  }
  if (status === 429) {
    const wait = response.headers.get("Retry-After");
    return new Problem(
      `Cloudflare's limit on queries is reached. Try again ${wait === null ? "in five minutes" : `in ${wait} seconds`}.`,
    );
  }
  const messages = errors.flatMap(({ message }) => (typeof message === "string" ? message : []));
  return new Problem(
    `Cloudflare did not answer the query (HTTP ${status})${messages.length === 0 ? "." : `: ${messages.join("; ")}`}`,
  );
};

/** The code of a failed connection, such as ENOTFOUND: its message may hold what was sent. */
const failureCode = (error: unknown): string => {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = isRecord(cause) ? cause["code"] : undefined;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : "unknown";
};

export type Rows = {
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly whole: boolean;
};

const INCOMPLETE =
  "The result is incomplete: Workers Logs holds more lines than could be read. Ask for a shorter or a more recent time range.";

/** Reads every row logged in a time range, whether it holds an event or not. */
const rowsOf = (
  { token, account }: WorkersLogsSettings,
  fetch: DiagnosticsFetch,
): ((timeframe: TimeRange) => Promise<Rows>) => {
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/observability/telemetry/query`;

  const page = async (timeframe: TimeRange, offset: string | undefined): Promise<unknown> => {
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          // Required, but any name does for a query that is not a saved one.
          queryId: "kushi-diagnostics",
          view: "events",
          timeframe,
          limit: PAGE,
          // Runs it without saving its results.
          dry: true,
          parameters: { datasets: [], filters: [] },
          ...(offset === undefined ? {} : { offset, offsetDirection: "next" }),
        }),
        signal: AbortSignal.timeout(60_000),
      });
      body = parseJson(await response.text());
    } catch (error) {
      throw new Problem(
        `Could not reach api.cloudflare.com (${failureCode(error)}). In a sandbox, check that its network rules allow that host: ${DOCUMENT}`,
      );
    }
    if (!response.ok || !isRecord(body) || body["success"] === false) throw refusal(response, body);
    const { result } = body;
    const events = isRecord(result) ? result["events"] : undefined;
    if (!isRecord(events)) {
      throw new Problem(
        "Cloudflare's answer holds no list of events: its query API may have changed (scripts/diagnostics/workers-logs.ts).",
      );
    }
    return events;
  };

  return async (timeframe) => {
    const rows = new Map<unknown, Readonly<Record<string, unknown>>>();
    let total: number | undefined;
    let offset: string | undefined;
    for (let pages = 0; pages < PAGES; pages++) {
      // Each page starts where the last one ended.
      const answer = await page(timeframe, offset);
      const { events, count } = isRecord(answer) ? answer : {};
      if (total === undefined && typeof count === "number") total = count;
      const before = rows.size;
      const got = list(events).filter(isRecord);
      for (const row of got) {
        const id = isRecord(row["$metadata"]) ? row["$metadata"]["id"] : undefined;
        // A row without an ID cannot be told from another, so it counts as one of its own.
        rows.set(id ?? row, row);
        if (typeof id === "string") offset = id;
      }
      const isAll = total === undefined ? got.length < PAGE : rows.size >= total;
      if (isAll) return { rows: [...rows.values()], whole: true };
      if (rows.size === before) break;
    }
    return { rows: [...rows.values()], whole: false };
  };
};

/**
 * The rows logged in `range` as Workers Logs gives them, with what it adds to
 * what was logged, oldest first: to see what it holds, whoever wrote it.
 */
export const workersLogsRows = async (
  settings: WorkersLogsSettings,
  fetch: DiagnosticsFetch,
  range: TimeRange,
): Promise<{ readonly rows: Rows["rows"]; readonly notices: readonly string[] }> => {
  const { rows, whole } = await rowsOf(settings, fetch)(range);
  return {
    rows: rows.toSorted((a, b) => Number(a["timestamp"]) - Number(b["timestamp"])),
    notices: whole ? [] : [INCOMPLETE],
  };
};

export const workersLogs = (
  settings: WorkersLogsSettings,
  fetch: DiagnosticsFetch,
  now: number,
): EventSource => {
  const read = rowsOf(settings, fetch);
  return async ({ from, to }) => {
    // A device sends its events later, days later after being offline, and a
    // line has the time it was logged. So what came after the range is asked
    // for too; on its own, so the range itself is whole even when that is not.
    const start = Math.max(from - MARGIN, now - RETENTION);
    const end = Math.min(to + MARGIN, now);
    const answers = [await read({ from: start, to: end })];
    if (end < now) answers.push(await read({ from: end, to: now }));

    const found = answers.flatMap(({ rows }) => rows.flatMap((row) => eventIn(row) ?? []));
    const events = found.filter((each) => each !== "cut");
    const cut = found.length - events.length;
    const notices: string[] = [];
    if (answers.some(({ whole }) => !whole)) {
      notices.push(INCOMPLETE);
    }
    if (cut > 0) {
      notices.push(`${cut} log line${cut === 1 ? "" : "s"} of an event could not be read.`);
    }
    return { events, notices };
  };
};
