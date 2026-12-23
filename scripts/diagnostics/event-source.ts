import type { LoggedEvent } from "./logged-event.ts";

/** From when to when, in milliseconds since the epoch, both included. */
export type TimeRange = { readonly from: number; readonly to: number };

export type FoundEvents = {
  /** In no order, and one sent twice may be there twice. */
  readonly events: readonly LoggedEvent[];
  /** What the reader has to know of them, such as that some are missing. */
  readonly notices: readonly string[];
};

/**
 * Where events come from. It gives at least all it has that happened in
 * `range`; what else it gives is left out by whoever asked.
 */
export type EventSource = (range: TimeRange) => Promise<FoundEvents>;
