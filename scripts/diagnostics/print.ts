// Diagnostic events as text for whoever looks for a problem.
import { isRecord } from "../../packages/core/src/lib/record/index.ts";
import { type SourcePlaces, stackIn } from "./source-places.ts";
import type { EventGroup, TimedEvent } from "./timeline.ts";

/** What a line tells in a place of its own, or what only `--json` gives. */
const NOT_LISTED: ReadonlySet<string> = new Set([
  ..."_tag id at source device operation durationMs sentAt receivedAt environment".split(" "),
]);

/** An ID short enough to read: the start of a UUID is enough to tell it from the others. */
const short = (id: string): string =>
  /^[0-9a-f-]{36}$|^[0-9a-f]{40}$/.test(id) ? id.slice(0, 8) : id;

const told = (value: unknown): string => {
  // Quoted when it could be taken for more than one value, or for a line of its own.
  if (typeof value === "string") {
    return /^[\w.:/+-]+$/.test(value) ? short(value) : JSON.stringify(value);
  }
  if (!isRecord(value)) return JSON.stringify(value);
  const { token, extension, size } = value;
  if (typeof token === "string") {
    const more = [
      ...(typeof extension === "string" ? [extension] : []),
      ...(typeof size === "number" ? [`${size} B`] : []),
    ];
    return more.length === 0 ? token : `${token}(${more.join(", ")})`;
  }
  return Object.entries(value)
    .map(([name, each]) => `${name}:${told(each)}`)
    .join(",");
};

const eventLines = async (event: TimedEvent, places: SourcePlaces): Promise<string[]> => {
  const { raw } = event;
  const environment = raw["environment"];
  const fields: string[] = [];
  const stack: string[] = [];
  for (const [name, value] of Object.entries(raw)) {
    if (NOT_LISTED.has(name)) continue;
    const frames = stackIn(value);
    if (frames === undefined) {
      fields.push(`${name}=${told(value)}`);
      continue;
    }
    for (const frame of frames) {
      const built = `${frame.source}:${frame.line}:${frame.column}`;
      // Only the app's files are deployed where their source maps can be read.
      const place = event.source === "app" ? await places.place(frame, event.commit) : undefined;
      stack.push(`      at ${place === undefined ? built : `${place} (${built})`}`);
    }
  }
  if (typeof environment === "string" && environment !== "production") {
    fields.push(`environment=${told(environment)}`);
  }
  const line = [
    new Date(event.time).toISOString(),
    event.device === undefined ? event.source : `${event.source} ${short(event.device)}`,
    event.tag,
    ...(typeof raw["durationMs"] === "number" ? [`${raw["durationMs"]} ms`] : []),
    ...(fields.length === 0 ? [] : [fields.join(" ")]),
  ].join("  ");
  return [line, ...stack];
};

/** `groups` as text: a line for each event, and a heading over each group of several. */
export const printed = async (
  groups: readonly EventGroup[],
  places: SourcePlaces,
): Promise<string> => {
  const blocks: string[] = [];
  for (const group of groups) {
    const lines: string[] = [];
    for (const event of group) {
      lines.push(...(await eventLines(event, places)));
    }
    if (group.length === 1) {
      blocks.push(lines.join("\n"));
      continue;
    }
    const operations = new Set(group.flatMap(({ operation }) => operation ?? []));
    const name = operations.size === 0 ? "request" : `operation ${[...operations].join(", ")}`;
    blocks.push(
      [`── ${name}, ${group.length} events`, ...lines.map((line) => `  ${line}`)].join("\n"),
    );
  }
  return [...blocks, ...places.notes()].map((block) => `${block}\n`).join("\n");
};
