// How much of the Diagnostic Log a device keeps and sends at once.
import { isRecord } from "../../lib/record/index.ts";
import { encodeUtf8 } from "../../lib/utf8/index.ts";
import type { DiagnosticEvent, EventTag } from "./event.ts";

/** How long an event is kept, on a device and in Workers Logs. A server takes none older. */
export const EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The most a device keeps, in bytes of JSON. */
export const BUFFER_BYTES = 5 * 1024 * 1024;

/** The most events in one batch. */
export const BATCH_EVENTS = 100;
/**
 * The most bytes a device sends in one batch. A browser lets a request go on
 * after its page is gone (`keepalive`) only up to 64 KB.
 */
export const BATCH_BYTES = 48 * 1024;
/**
 * The most bytes of a batch a server takes. All of it is logged by one
 * request, of which Workers Logs keeps 256 KB.
 */
export const BATCH_MAX_BYTES = 128 * 1024;

/** The size of `event`, as JSON. */
export const bytesOf = (event: unknown): number => encodeUtf8(JSON.stringify(event)).byteLength;

/** How full a buffer that was too full is left, so that not every event after has it cleared again. */
const LEFT_FULL = 0.9;

/** An event as `overCapacity` weighs it. */
export type Weighed = Pick<DiagnosticEvent, "at"> & {
  readonly bytes: number;
  /** Whether it is a problem marker (`isMarker`). */
  readonly marker: boolean;
};

const MARKER: EventTag = "ProblemMarker";

/** Whether `event`, as a device keeps it, is a problem marker (問題標記). */
export const isMarker = (event: unknown): boolean => isRecord(event) && event["_tag"] === MARKER;

/**
 * Which of `kept` go when they are more than `limit` bytes together: the
 * oldest, and problem markers only once nothing else is left.
 */
export const overCapacity = <Kept extends Weighed>(
  kept: readonly Kept[],
  limit: number = BUFFER_BYTES,
): readonly Kept[] => {
  let total = kept.reduce((sum, each) => sum + each.bytes, 0);
  if (total <= limit) return [];
  const gone: Kept[] = [];
  for (const each of kept.toSorted((a, b) => Number(a.marker) - Number(b.marker) || a.at - b.at)) {
    if (total <= limit * LEFT_FULL) break;
    gone.push(each);
    total -= each.bytes;
  }
  return gone;
};

/** `items` in batches of at most `BATCH_EVENTS` and `BATCH_BYTES`, in order; `sent` is what goes out of one. */
export const batchesOf = <Item extends { readonly sent: unknown }>(
  items: readonly Item[],
): readonly (readonly Item[])[] => {
  const batches: Item[][] = [];
  let bytes = 0;
  for (const item of items) {
    // And the comma after it.
    const size = bytesOf(item.sent) + 1;
    const last = batches.at(-1);
    if (last === undefined || last.length >= BATCH_EVENTS || bytes + size > BATCH_BYTES) {
      batches.push([item]);
      bytes = size;
    } else {
      last.push(item);
      bytes += size;
    }
  }
  return batches;
};
