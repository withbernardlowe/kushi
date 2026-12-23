// State the tabs of one browser share: kept in a store all of them read and
// change (the local cache's pending list and reports), each tab holding it
// as it last saw it. Where the store refuses (site data blocked, quota
// full), the tab goes on with what it holds, and puts it back into the store
// once that works again.

/** Where shared state is kept; both give undefined when the browser refuses. */
export type SharedStore<T> = {
  readonly read: () => Promise<T | undefined>;
  /** Applies `change` to what is kept now, keeps the result, and gives it, no other tab in between. */
  readonly update: (change: (state: T) => T) => Promise<T | undefined>;
};

export type SharedStateOptions<T> = {
  readonly store: SharedStore<T>;
  readonly initial: T;
  /**
   * `stored` with what this tab changed while the store refused: what it
   * made of `base` is `mine`.
   */
  readonly merge: (stored: T, base: T, mine: T) => T;
  /**
   * Told each time the state is seen in the store, before this tab changes
   * it: `before` as this tab last had it, `after` with what other tabs did
   * since, if anything.
   */
  readonly changedElsewhere?: (before: T, after: T) => void;
};

export type SharedState<T> = {
  /** The state as this tab last saw it. */
  readonly current: () => T;
  /** Reads what is kept for the first time: nothing in it counts as changed elsewhere. */
  readonly load: () => Promise<void>;
  /** Reads the state again, as other tabs may have changed it. */
  readonly reread: () => Promise<void>;
  /**
   * Changes the latest state, whatever other tabs did to it meanwhile, and
   * gives what `change` gives beside the new state. While `change` runs,
   * `current` is the state it is given. It may run twice.
   */
  readonly update: <R>(change: (state: T) => readonly [T, R]) => Promise<R>;
};

export const sharedState = <T>(options: SharedStateOptions<T>): SharedState<T> => {
  const { store, merge, changedElsewhere } = options;
  let current = options.initial;
  /** What the store last held, while this tab has changes it refused. */
  let refused: { readonly base: T } | undefined;

  /** Takes what the store holds as the current state, this tab's refused changes put on it. */
  const see = (stored: T): T => {
    const before = current;
    if (refused === undefined) current = stored;
    else {
      current = merge(stored, refused.base, before);
      refused = { base: stored };
    }
    changedElsewhere?.(before, current);
    return current;
  };

  return {
    current: () => current,
    load: async () => {
      current = (await store.read()) ?? current;
    },
    reread: async () => {
      const stored = await store.read();
      if (stored !== undefined) see(stored);
    },
    update: async <R>(change: (state: T) => readonly [T, R]): Promise<R> => {
      const made: { given?: { readonly value: R } } = {};
      const kept = await store.update((stored) => {
        const [next, value] = change(see(stored));
        made.given = { value };
        return next;
      });
      if (kept !== undefined && made.given !== undefined) {
        current = kept;
        refused = undefined;
        return made.given.value;
      }
      refused ??= { base: current };
      const [next, value] = change(current);
      current = next;
      return value;
    },
  };
};

/** `merge` for a list whose items `keyOf` tells apart: what `mine` added, changed or took off `base`. */
export const mergeByKey = <T>(
  stored: readonly T[],
  base: readonly T[],
  mine: readonly T[],
  keyOf: (item: T) => string,
): readonly T[] => {
  const was = new Map(base.map((item) => [keyOf(item), item]));
  const is = new Map(mine.map((item) => [keyOf(item), item]));
  const there = new Set(stored.map(keyOf));
  const changedHere = (item: T) => was.get(keyOf(item)) !== item;
  return [
    ...stored.flatMap((item) => {
      const own = is.get(keyOf(item));
      if (own === undefined) return was.has(keyOf(item)) ? [] : [item];
      return [changedHere(own) ? own : item];
    }),
    ...mine.filter((item) => !there.has(keyOf(item)) && changedHere(item)),
  ];
};
