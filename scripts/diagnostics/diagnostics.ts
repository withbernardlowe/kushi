// `pnpm diagnostics`: looks up the Diagnostic Log (診斷紀錄, ADR 0019) of the
// last seven days in Workers Logs, or in a diagnostic file (診斷檔), and prints
// it in order. It only reads. How to use and set it up:
// docs/agents/diagnostics.md.
import { parseArgs } from "node:util";
import {
  type MarkerCode,
  parseMarkerCode,
} from "../../packages/core/src/sync/diagnostics/marker-code.ts";
import { diagnosticFile } from "./diagnostic-file.ts";
import type { EventSource, TimeRange } from "./event-source.ts";
import { printed } from "./print.ts";
import { type DiagnosticsFetch, DOCUMENT, Problem } from "./problem.ts";
import { sourcePlaces } from "./source-places.ts";
import {
  aroundMarker,
  type EventGroup,
  inRange,
  markerIn,
  rangeAround,
  type Selection,
  selected,
  timeline,
} from "./timeline.ts";
import { RETENTION, workersLogs, workersLogsRows, workersLogsSettings } from "./workers-logs.ts";

export type { DiagnosticsFetch } from "./problem.ts";

const USAGE = `Usage: pnpm diagnostics [--from <time>] [--to <time>] [--device <id>] [--kind <kind>] [--json] [--app <origin>]
       pnpm diagnostics <code> [--json] [--app <origin>]
       pnpm diagnostics --file <path> [<code> or the options above]
       pnpm diagnostics --rows [--from <time>] [--to <time>]
  <code>        What 標記問題… gave (K7M-3QX): what its device and the server did from 15
                minutes before the marker to 5 minutes after.
  --from, --to  How long ago (30m, 2h, 3d) or a time with its zone (2026-12-20T21:00+08:00).
                From an hour ago until now when left out.
  --device      A device's ID, or how it begins; with what the server did for it.
  --file        A diagnostic file, which 標記問題… gives in local mode: read in place of the
                server's log, without a token; all of it when no time is given.
  --kind        A kind of event (ServerRequest) or what a request asked for (files, search).
  --json        The events as they were logged, one on each line.
  --rows        Every row Workers Logs holds, whole and with what it adds itself, one on each
                line. It may hold URLs, and so names: do not pass it on.
  --app         The deployed app whose source maps to read stacks with.
See ${DOCUMENT}.`;

export type DiagnosticsDeps = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: DiagnosticsFetch;
  readonly now: () => number;
  /** The text of the file at `path`, as the person typed it; rejects when it cannot be read. */
  readonly readFile: (path: string) => Promise<string>;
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

/** The range in a file: all of it unless told, as a device's clock may be ahead and a file old. */
const parseFileRange = (
  from: string | undefined,
  to: string | undefined,
  now: number,
): TimeRange => {
  const range = {
    from: from === undefined ? -Infinity : parseTime("--from", from, now),
    to: to === undefined ? Infinity : parseTime("--to", to, now),
  };
  if (range.from >= range.to) throw new Problem("--from has to be before --to.", 2);
  return range;
};

const parseApp = (text: string): string => {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url === undefined || !/^https?:$/.test(url.protocol)) {
    throw new Problem(`--app takes an origin such as https://kushi.example, not "${text}".`, 2);
  }
  return url.origin;
};

/** The time range `--rows` asks for, which goes with nothing that chooses events. */
const parseRows = (
  positionals: readonly string[],
  options: Readonly<Record<string, unknown>> & {
    readonly from?: string | undefined;
    readonly to?: string | undefined;
  },
  now: number,
): TimeRange => {
  const extra = ["device", "kind", "file"].filter((name) => options[name] !== undefined);
  if (extra.length > 0 || options["json"] === true || positionals.length > 0) {
    throw new Problem(`--rows takes only --from and --to.\n${USAGE}`, 2);
  }
  return parseRange(options.from ?? "1h", options.to, now);
};

type Asked = {
  /** The time range to print every row of, in place of events. */
  readonly rows?: undefined;
  /** Which events: those around a problem marker, or those a selection takes. */
  readonly of: MarkerCode | Selection;
  /** The path of the diagnostic file to look in; undefined for the server's log. */
  readonly file: string | undefined;
  readonly json: boolean;
  readonly app: string;
};

/** The code of a problem marker in the command's only argument; undefined without one. */
const parseCode = (
  positionals: readonly string[],
  options: Readonly<Record<string, unknown>>,
): MarkerCode | undefined => {
  const [text] = positionals;
  if (text === undefined) return undefined;
  const code = parseMarkerCode(text);
  if (code === undefined || positionals.length > 1) {
    throw new Problem(`"${positionals.join(" ")}" is not the code of one marker.\n${USAGE}`, 2);
  }
  const extra = ["from", "to", "device", "kind"].filter((name) => options[name] !== undefined);
  if (extra.length > 0) {
    throw new Problem(
      `The code of a marker already says when and which device: leave out ${extra.map((name) => `--${name}`).join(", ")}.`,
      2,
    );
  }
  return code;
};

const parseCommand = (
  args: readonly string[],
  deps: DiagnosticsDeps,
  now: number,
): Asked | { readonly rows: TimeRange } => {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        from: { type: "string" },
        to: { type: "string" },
        device: { type: "string" },
        kind: { type: "string" },
        file: { type: "string" },
        json: { type: "boolean", default: false },
        rows: { type: "boolean", default: false },
        app: { type: "string", default: deps.app },
      },
    }));
  } catch (error) {
    throw new Problem(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`, 2);
  }
  if (values.rows) return { rows: parseRows(positionals, values, now) };
  return {
    of: parseCode(positionals, values) ?? {
      range:
        values.file === undefined
          ? parseRange(values.from ?? "1h", values.to, now)
          : parseFileRange(values.from, values.to, now),
      device: values.device,
      kind: values.kind,
    },
    file: values.file,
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

/** How far back a marker is looked for, one after another: most are of a moment ago. */
const LOOK_BACK = [UNITS.h, UNITS.d, RETENTION];

type Looked = {
  readonly groups: readonly EventGroup[];
  readonly notices: readonly string[];
  /** What to say when there are no `groups`. */
  readonly none: string;
};

const notSent = (code: MarkerCode): string =>
  `No marker ${code} was found. It may not have been sent yet: a device that is offline sends it once it is online again, and Workers Logs takes up to a minute to show it. Or it is more than 7 days old. Check the code too.\n`;

const lookForMarker = async (
  code: MarkerCode,
  source: EventSource,
  now: number,
  /** What to say when it is not there. */
  missing: (code: MarkerCode) => string,
): Promise<Looked> => {
  let notices: readonly string[] = [];
  for (const back of LOOK_BACK) {
    // A marker is logged after it was made, however late, so in one of these.
    const from = now - back;
    const found = await source({ from, to: now });
    notices = found.notices;
    const groups = timeline(found.events);
    const marker = markerIn(groups, code);
    if (marker === undefined) continue;
    const range = rangeAround(marker);
    if (range.from >= from && notices.length === 0) {
      return { groups: aroundMarker(groups, marker), notices, none: "" };
    }
    const around = await source(range);
    return {
      groups: aroundMarker(timeline(around.events), marker),
      notices: around.notices,
      none: "",
    };
  }
  return {
    groups: [],
    notices,
    none: missing(code),
  };
};

const lookFor = async (selection: Selection, source: EventSource): Promise<Looked> => {
  const { events, notices } = await source(selection.range);
  const all = timeline(events);
  const groups = selected(all, selection);
  return { groups, notices, none: nothingFound(inRange(all, selection.range)) };
};

const look = async (args: readonly string[], deps: DiagnosticsDeps): Promise<void> => {
  const now = deps.now();
  const asked = parseCommand(args, deps, now);
  if (asked.rows !== undefined) {
    const settings = workersLogsSettings(deps.env);
    const { rows, notices } = await workersLogsRows(settings, deps.fetch, asked.rows);
    for (const notice of notices) deps.stderr(`${notice}\n`);
    for (const row of rows) deps.stdout(`${JSON.stringify(row)}\n`);
    return;
  }
  const { of, file, json, app } = asked;
  const source =
    file === undefined
      ? workersLogs(workersLogsSettings(deps.env), deps.fetch, now)
      : await diagnosticFile(file, deps.readFile);
  const missing =
    file === undefined
      ? notSent
      : (code: MarkerCode) =>
          `No marker ${code} is in this file. Its name has the code of its own.\n`;

  const { groups, notices, none } =
    typeof of === "string"
      ? await lookForMarker(of, source, now, missing)
      : await lookFor(of, source);
  // Not among the events, so --json stays one event on each line.
  for (const notice of notices) deps.stderr(`${notice}\n`);
  if (json) {
    for (const { raw } of groups.flat()) deps.stdout(`${JSON.stringify(raw)}\n`);
    if (groups.length === 0 && typeof of === "string") deps.stderr(none);
  } else if (groups.length === 0) {
    deps.stdout(none);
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
