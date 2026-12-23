// The events a device keeps (裝置上的暫存) until they are sent, or for seven
// days where there is nowhere to send them. Where they are kept is each
// platform's: IndexedDB in the app, a file for the CLI.
import type { DiagnosticEvent } from "./event.ts";
import {
  BUFFER_BYTES,
  bytesOf,
  EVENT_AGE_MS,
  isMarker,
  overCapacity,
  type Weighed,
} from "./limits.ts";

/**
 * The vault events are about, as far as where they go: on the server at the
 * origin `server`; without one it is on this device only (本機模式), and its
 * events are never sent anywhere.
 */
export type VaultPlace =
  | { readonly server: string; readonly vault: string }
  | { readonly server?: undefined; readonly vault?: string };

/** An event kept, and the origin of the server it may be sent to; undefined: it stays here. */
export type KeptEvent = { readonly event: DiagnosticEvent; readonly server: string | undefined };

/**
 * Keeps events. Storage that refuses keeps nothing and gives nothing; none of
 * these ever rejects. Events older than `EVENT_AGE_MS` go, and once there are
 * more than `BUFFER_BYTES`, the oldest do, problem markers last (`overCapacity`).
 */
export interface EventBuffer {
  /** Gives whether the storage took them. */
  readonly add: (kept: readonly KeptEvent[]) => Promise<boolean>;
  /** The oldest `most` events for `server` (undefined: those that stay here), after `after` when given. */
  readonly read: (
    server: string | undefined,
    most: number,
    after?: DiagnosticEvent,
  ) => Promise<readonly DiagnosticEvent[]>;
  readonly remove: (kept: readonly KeptEvent[]) => Promise<void>;
}

/** The order of events: when they happened, then by ID. */
export const compareEvents = (a: DiagnosticEvent, b: DiagnosticEvent): number =>
  a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A buffer in memory: for tests, or to load what a file holds into and save again. */
export const createMemoryEventBuffer = ({
  now,
  bytes: limit = BUFFER_BYTES,
}: {
  /** The time of day, in milliseconds. */
  readonly now: () => number;
  /** The most it keeps, in bytes. */
  readonly bytes?: number;
}): EventBuffer & {
  /** All it keeps, oldest first. */
  readonly all: () => readonly KeptEvent[];
} => {
  type Entry = KeptEvent & Weighed;
  let entries: readonly Entry[] = [];
  const clear = () => {
    const recent = entries.filter((entry) => entry.at >= now() - EVENT_AGE_MS);
    const gone = new Set(overCapacity(recent, limit));
    entries = recent.filter((entry) => !gone.has(entry));
  };
  return {
    all: () => {
      clear();
      return entries.map(({ event, server }) => ({ event, server }));
    },
    add: async (kept) => {
      const added = kept.map((each) => ({
        ...each,
        at: each.event.at,
        bytes: bytesOf(each.event),
        marker: isMarker(each.event),
      }));
      entries = [...entries, ...added].toSorted((a, b) => compareEvents(a.event, b.event));
      clear();
      return true;
    },
    read: async (server, most, after) => {
      clear();
      return entries
        .filter(
          (entry) =>
            entry.server === server &&
            (after === undefined || compareEvents(entry.event, after) > 0),
        )
        .slice(0, most)
        .map((entry) => entry.event);
    },
    remove: async (kept) => {
      entries = entries.filter(
        (entry) =>
          !kept.some((each) => each.server === entry.server && each.event.id === entry.event.id),
      );
    },
  };
};
