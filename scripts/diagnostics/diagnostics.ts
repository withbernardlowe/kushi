// `pnpm diagnostics`: looks up the Diagnostic Log (診斷紀錄, ADR 0019) of the
// last seven days in Workers Logs, and prints it in order. It only reads. How
// to use and set it up: docs/agents/diagnostics.md.
import { parseArgs } from "node:util";
import type { TimeRange } from "./event-source.ts";
import { printed } from "./print.ts";
import { type DiagnosticsFetch, DOCUMENT, Problem } from "./problem.ts";
import { sourcePlaces } from "./source-places.ts";
import { type EventGroup, inRange, type Selection, selected, timeline } from "./timeline.ts";
import { RETENTION, workersLogs, workersLogsSettings } from "./workers-logs.ts";

export type { DiagnosticsFetch } from "./problem.ts";

const USAGE = `Usage: pnpm diagnostics [--from <time>] [--to <time>] [--device <id>] [--kind <kind>] [--json] [--app <origin>]
  --from, --to  How long ago (30m, 2h, 3d) or a time with its zone (2026-12-20T21:00+08:00).
                From an hour ago until now when left out.
  --device      A device's ID, or how it begins; with what the server did for it.
  --kind        A kind of event (ServerRequest) or what a request asked for (files, search).
  --json        The events as they were logged, one on each line.
  --app         The deployed app whose source maps to read stacks with.
See ${DOCUMENT}.`;

export type DiagnosticsDeps = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: DiagnosticsFetch;
  readonly now: () => number;
  /** The origin of the deployed app, unless --app names another. */
  readonly app: string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
};

const UNITS = { m: 60_000, h: 60 * 60_000, d: 24 * 60 * 60_000 } as const;

/** The time `text` tells for `option`, in milliseconds since the epoch. */
const parseTime = (option: string, text: string, now: number): number => {
  const ago = /^(\d+)([mhd])$/.exec(text);
  const unit = Object.entries(UNITS).find(([name]) => name === ago?.[2])?.[1];
  if (ago !== null && unit !== undefined) return now - Number(ago[1]) * unit;
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(text)) {
    const time = Date.parse(text);
    if (!Number.isNaN(time)) return time;
  }
  throw new Problem(
    `${option} takes how long ago (30m, 2h, 3d) or a time with its zone (2026-12-20T21:00+08:00), not "${text}".`,
    2,
  );
};

const parseRange = (from: string, to: string | undefined, now: number): TimeRange => {
  const range = {
    from: parseTime("--from", from, now),
    to: to === undefined ? now : Math.min(parseTime("--to", to, now), now),
  };
  if (range.from >= range.to) throw new Problem("--from has to be before --to, and before now.", 2);
  if (range.from < now - RETENTION) {
    throw new Problem("Workers Logs keeps only the last 7 days: --from has to be within them.", 2);
  }
  return range;
};

const parseApp = (text: string): string => {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url === undefined || !/^https?:$/.test(url.protocol)) {
    throw new Problem(`--app takes an origin such as https://kushi.example, not "${text}".`, 2);
  }
  return url.origin;
};

type Asked = { readonly selection: Selection; readonly json: boolean; readonly app: string };

const parseCommand = (args: readonly string[], deps: DiagnosticsDeps, now: number): Asked => {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        from: { type: "string", default: "1h" },
        to: { type: "string" },
        device: { type: "string" },
        kind: { type: "string" },
        json: { type: "boolean", default: false },
        app: { type: "string", default: deps.app },
      },
    }));
  } catch (error) {
    throw new Problem(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`, 2);
  }
  return {
    selection: {
      range: parseRange(values.from, values.to, now),
      device: values.device,
      kind: values.kind,
    },
    json: values.json,
    app: parseApp(values.app),
  };
};

const names = (values: readonly (string | undefined)[]): string =>
  [...new Set(values.filter((value) => value !== undefined))].toSorted().join(", ") || "none";

/** What to say when nothing was found: what there is instead, to ask for next. */
const nothingFound = (groups: readonly EventGroup[]): string => {
  const events = groups.flat();
  return events.length === 0
    ? "No events in this time range.\n"
    : `No events match. In this time range there are ${events.length} others.\nKinds: ${names(events.map(({ tag }) => tag))}\nDevices: ${names(events.map(({ device }) => device))}\n`;
};

const look = async (args: readonly string[], deps: DiagnosticsDeps): Promise<void> => {
  const now = deps.now();
  const { selection, json, app } = parseCommand(args, deps, now);
  const source = workersLogs(workersLogsSettings(deps.env), deps.fetch, now);

  const { events, notices } = await source(selection.range);
  const all = timeline(events);
  const groups = selected(all, selection);
  // Not among the events, so --json stays one event on each line.
  for (const notice of notices) deps.stderr(`${notice}\n`);
  if (json) {
    for (const { raw } of groups.flat()) deps.stdout(`${JSON.stringify(raw)}\n`);
  } else if (groups.length === 0) {
    deps.stdout(nothingFound(inRange(all, selection.range)));
  } else {
    deps.stdout(await printed(groups, sourcePlaces(app, deps.fetch)));
  }
};

/** Runs the command with `args`; gives its exit code. Whatever it prints, the token is not in it. */
export const runDiagnostics = async (
  args: readonly string[],
  deps: DiagnosticsDeps,
): Promise<number> => {
  const token = deps.env["KUSHI_LOGS_TOKEN"]?.trim() ?? "";
  const without = (text: string): string =>
    token === "" ? text : text.replaceAll(token, "[KUSHI_LOGS_TOKEN]");
  const stdout = (text: string): void => deps.stdout(without(text));
  const stderr = (text: string): void => deps.stderr(without(text));
  try {
    await look(args, { ...deps, stdout, stderr });
    return 0;
  } catch (error) {
    if (error instanceof Problem) {
      stderr(`${error.message}\n`);
      return error.exitCode;
    }
    stderr(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    return 1;
  }
};
