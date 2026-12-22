/** Reading what the rows near the view show, once for each version of a file. */
import type { NotePath } from "@kushi/core/core/vault/index.ts";

/** What reading one file gave; undefined when it could not be read now. */
export type ReadAt<T> =
  /** `version` is the one `value` is of; undefined when it is of none, to be read again. */
  { readonly value: T | undefined; readonly version: string | undefined } | undefined;

/** The version of each file as last listed or written. */
export type ListedVersions = ReadonlyMap<NotePath, string>;

/** Not listed with a version: no version read is the same, so it is read again at each listing. */
export const UNKNOWN_VERSION = "";

export type ReadsByVersion<T> = {
  /** What was read of the file at `path`; its older version's until the newer one is read. */
  readonly of: (path: NotePath) => T | undefined;
  /** Reads what is wanted and not read yet at the version listed, as much at once as allowed; the rest follows. */
  readonly readWanted: () => void;
  /** Has what could not be read tried again the next time it is wanted. */
  readonly tryAgain: () => void;
};

/** What is known of a file, and what to tell a reading worth trying again by. */
type Kept<T> = {
  readonly value: T | undefined;
  /** The version `value` is of; undefined when it is of none. */
  readonly version: string | undefined;
  /** The version listed, and the round, when the file was last asked for. */
  readonly askedAt: string;
  readonly round: number;
};

export const createReadsByVersion = <T>(options: {
  /** The files wanted now, those to read first in front. */
  readonly wanted: () => Iterable<NotePath>;
  readonly listed: () => ListedVersions;
  /** How many files one `read` is given, and how many of those run at once. */
  readonly size: number;
  readonly atOnce: number;
  /** Reads `paths`, whose versions `listed` has as they are asked for. */
  readonly read: (
    paths: readonly NotePath[],
    listed: ListedVersions,
  ) => Promise<ReadonlyMap<NotePath, ReadAt<T>>>;
  /** Told of the files one `read` was given once `of` gives what came of it. */
  readonly changed: (paths: readonly NotePath[]) => void;
}): ReadsByVersion<T> => {
  const kept = new Map<NotePath, Kept<T>>();
  const reading = new Set<NotePath>();
  let round = 0;
  let requests = 0;

  /** The next files to read. */
  const next = (): NotePath[] => {
    const listed = options.listed();
    const paths: NotePath[] = [];
    for (const path of options.wanted()) {
      const version = listed.get(path);
      if (version === undefined || reading.has(path) || paths.includes(path)) continue;
      const last = kept.get(path);
      const isRead =
        last !== undefined &&
        (last.version === version || (last.askedAt === version && last.round === round));
      if (!isRead) paths.push(path);
      if (paths.length === options.size) break;
    }
    return paths;
  };

  const readWanted = () => {
    while (requests < options.atOnce) {
      const paths = next();
      if (paths.length === 0) return;
      const asked = { listed: options.listed(), round };
      requests += 1;
      for (const path of paths) reading.add(path);
      void options
        .read(paths, asked.listed)
        .then((read) => {
          for (const path of paths) {
            const outcome = read.get(path);
            kept.set(path, {
              // What could not be read again stays as it was.
              value: outcome === undefined ? kept.get(path)?.value : outcome.value,
              version: outcome?.version,
              askedAt: asked.listed.get(path) ?? UNKNOWN_VERSION,
              round: asked.round,
            });
          }
          options.changed(paths);
        })
        .finally(() => {
          requests -= 1;
          for (const path of paths) reading.delete(path);
          readWanted();
        });
    }
  };

  return {
    of: (path) => kept.get(path)?.value,
    readWanted,
    tryAgain: () => {
      round += 1;
    },
  };
};
