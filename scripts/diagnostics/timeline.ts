// Puts diagnostic events in order, wherever they came from: each once, on one
// clock, those of one operation together.
import type { TimeRange } from "./event-source.ts";
import type { LoggedEvent } from "./logged-event.ts";

/** An event, and when it happened on the server's clock. */
export type TimedEvent = LoggedEvent & { readonly time: number };
/** The events of one operation or one request, oldest first; or one that is part of none. */
export type EventGroup = readonly [TimedEvent, ...TimedEvent[]];

/**
 * How much of the time between sending and receiving is taken to be the way
 * there, and not a wrong clock, when another batch of the device was faster.
 */
const SLOWEST_SENDING = 10_000;

/**
 * Tells the time of each event on the server's clock. What lies between a
 * batch's sending and its receiving is the difference of the clocks and the
 * time it was under way. The fastest of a device's batches comes closest to
 * the difference alone, and one difference for all keeps the device's own
 * order. A batch far off that was sent on a clock set differently.
 */
const onOneClock = (events: readonly LoggedEvent[]): TimedEvent[] => {
  const byDevice = Map.groupBy(events, ({ device }) => device);
  return [...byDevice.values()].flatMap((own) => {
    const offsets = [...new Set(own.map(({ offset }) => offset))];
    const difference = new Map(
      offsets.map((offset) => [
        offset,
        Math.min(...offsets.filter((other) => offset - other <= SLOWEST_SENDING)),
      ]),
    );
    return own.map((event) => ({
      ...event,
      time: event.at + (difference.get(event.offset) ?? event.offset),
    }));
  });
};

/** `events` in groups, each group and the groups themselves by time. */
export const timeline = (events: readonly LoggedEvent[]): EventGroup[] => {
  const once = [...new Map(events.map((event) => [event.id, event])).values()];
  const sorted = onOneClock(once).toSorted((a, b) => a.time - b.time);

  // Two events belong together when they share an operation or a request, or
  // each shares one with a third: each key leads to another of its group,
  // and the last one of them names the group.
  const next = new Map<string, string>();
  const groupOf = (key: string): string => {
    let last = key;
    for (let after = next.get(last); after !== undefined; after = next.get(last)) last = after;
    if (last !== key) next.set(key, last);
    return last;
  };
  const keyOf = ({ id, operation, request }: TimedEvent): string => {
    if (operation !== undefined) return `operation ${operation}`;
    return request === undefined ? `event ${id}` : `request ${request}`;
  };
  for (const event of sorted) {
    if (event.request === undefined) continue;
    const [one, other] = [groupOf(keyOf(event)), groupOf(`request ${event.request}`)];
    if (one !== other) next.set(other, one);
  }
  // As the events are by time, so are the groups, and what is in each.
  return [...Map.groupBy(sorted, (event) => groupOf(keyOf(event))).values()].flatMap(
    ([first, ...rest]): EventGroup[] => (first === undefined ? [] : [[first, ...rest]]),
  );
};

export type Selection = {
  readonly range: TimeRange;
  /** A device's ID, or how it begins. */
  readonly device?: string | undefined;
  /** A kind of event (its `_tag`), or what a request asked the server for (its `route`). */
  readonly kind?: string | undefined;
};

/** The groups with an event in the range; and whole, as half an operation tells little. */
export const inRange = (groups: readonly EventGroup[], { from, to }: TimeRange): EventGroup[] =>
  groups.filter((group) => group.some(({ time }) => time >= from && time <= to));

/** How long before a problem marker its story begins, and how long after it ends. */
const BEFORE_MARKER = 15 * 60_000;
const AFTER_MARKER = 5 * 60_000;

/** The time to look at for what went on around `marker`. */
export const rangeAround = ({ time }: TimedEvent): TimeRange => ({
  from: time - BEFORE_MARKER,
  to: time + AFTER_MARKER,
});

/** The marker (問題標記) with this code; the last, should two have the same. */
export const markerIn = (groups: readonly EventGroup[], code: string): TimedEvent | undefined =>
  groups
    .flat()
    .filter(({ tag, raw }) => tag === "ProblemMarker" && raw["code"] === code)
    .reduce<TimedEvent | undefined>(
      (last, each) => (last === undefined || each.time > last.time ? each : last),
      undefined,
    );

/**
 * The groups around `marker`: what its device did, and what the server did
 * for its vault, for no vault, or for the device. Another device's are left
 * out, with what the server did for them.
 */
export const aroundMarker = (groups: readonly EventGroup[], marker: TimedEvent): EventGroup[] => {
  const vault = marker.raw["vault"];
  return inRange(groups, rangeAround(marker)).filter((group) => {
    const devices = new Set(group.flatMap(({ device }) => device ?? []));
    if (devices.size > 0) return marker.device !== undefined && devices.has(marker.device);
    return group.some(({ raw }) => raw["vault"] === undefined || raw["vault"] === vault);
  });
};

/**
 * The groups `selection` asks for: with an event in the range, one of the
 * device, and one of the kind. The server's events name no device, so they
 * are found through the operation they are part of.
 */
export const selected = (
  groups: readonly EventGroup[],
  { range, device, kind }: Selection,
): EventGroup[] =>
  inRange(groups, range).filter(
    (group) =>
      (device === undefined || group.some((event) => event.device?.startsWith(device) === true)) &&
      (kind === undefined || group.some(({ tag, raw }) => tag === kind || raw["route"] === kind)),
  );
