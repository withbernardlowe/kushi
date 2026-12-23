// Looking at a Local Copy's folder for changes made outside Kushi.

/**
 * The longest a look that took long has the next one wait (ms): well above
 * ten times any real look, which one the computer slept through is not.
 */
const LONGEST_REST = 10 * 60_000;

/**
 * How long after a look the next comes, the last having taken `took` ms: at
 * least ten times that, so a big vault is not looked at nearly all the time.
 */
export const nextLookDelay = (lookEvery: number, took: number): number =>
  Math.max(lookEvery, Math.min(10 * took, LONGEST_REST));
