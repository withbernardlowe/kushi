// A mutex for the browser tests' commands. It lives in Node because every
// browser test file talks to the same Node process, so a lock held here is
// seen by all of them (see the clipboard commands in browser-commands.ts).

/** A lock held by one holder at a time, handed to waiters in the order they asked. */
export type Lock = {
  /** Waits until the lock is free, takes it, and gives back the token that releases it. */
  readonly acquire: () => Promise<number>;
  /** Releases the lock taken with `token`; throws if `token` does not hold it. */
  readonly release: (token: number) => void;
};

export const createLock = (): Lock => {
  let holder: number | undefined;
  let lastToken = 0;
  const waiting: Array<(token: number) => void> = [];

  const handTo = (give: (token: number) => void) => {
    lastToken += 1;
    holder = lastToken;
    give(holder);
  };

  return {
    acquire: () =>
      new Promise<number>((resolve) => {
        if (holder === undefined) handTo(resolve);
        else waiting.push(resolve);
      }),
    release: (token) => {
      if (holder !== token) throw new Error(`token ${token} does not hold the lock`);
      holder = undefined;
      const next = waiting.shift();
      if (next !== undefined) handTo(next);
    },
  };
};
