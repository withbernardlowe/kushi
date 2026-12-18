// How long to wait before trying again the files the server failed on (5xx,
// see `UnsyncedReason`): longer each time it fails again, so a server in
// trouble is not asked over and over.

const FIRST_DELAY_MS = 15_000;
const LONGEST_DELAY_MS = 5 * 60_000;

/**
 * The wait before the next sync, in ms, after a sync that `failed` on some
 * file or did not: 15 s at first, twice the `previous` wait each time after,
 * at most 5 minutes. Undefined, nothing to try again, once a sync has not
 * failed; the next failure starts from 15 s again.
 */
export const nextRetryDelay = (
  previous: number | undefined,
  failed: boolean,
): number | undefined => {
  if (!failed) return undefined;
  if (previous === undefined) return FIRST_DELAY_MS;
  return Math.min(previous * 2, LONGEST_DELAY_MS);
};
