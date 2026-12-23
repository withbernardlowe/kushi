// Looking at a Local Copy's folder for changes made outside Kushi, by
// Obsidian say: now and then, one tab for all that have the Local Copy open,
// and in each on coming back to Kushi. A look runs under the syncs' lock, but
// never in a sync's way: it is given up for one, in any tab.
import { fromPromise } from "@kushi/core/lib/result/index.ts";
import type { MirrorBase } from "@kushi/core/sync/index.ts";
import type { FileSystemLocalFolder } from "./file-system-local-folder.ts";
import {
  type FolderSnapshot,
  sameSnapshot,
  snapshotOf,
  withSynced,
} from "./local-copy-snapshot.ts";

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

export type FolderLooksOptions = {
  /** Names the Local Copy among the browser's tabs, for the lock and the channel. */
  readonly sharedName: string;
  /** How long after one look now and then the next comes (ms), or longer (`nextLookDelay`). */
  readonly lookEvery: number;
  /** Where the browser says the person came back to Kushi. */
  readonly events: EventTarget | undefined;
  /** Runs a look alone, under the syncs' lock. */
  readonly exclusively: <T>(look: () => Promise<T>) => Promise<T>;
  /** The folder, once it could be opened. */
  readonly folder: () => Promise<FileSystemLocalFolder | undefined>;
  /** Whether a look may begin: no sync runs in this tab, nor is syncing stopped. */
  readonly mayLook: () => boolean;
  /** The paths (NFC) Kushi changed and is about to send: no change made outside. */
  readonly aboutToSend: () => ReadonlySet<string>;
  /** Told when a look found a change made outside Kushi: one now and then, or on coming back. */
  readonly changed: (by: "look" | "return") => void;
  /** Told how long each look not given up took (ms), and whether it found such a change. */
  readonly looked?: (by: "look" | "return", took: number, changed: boolean) => void;
  /** Told when the person came back to Kushi, maybe twice for one time. */
  readonly cameBack: () => void;
};

export type FolderLooks = {
  /** Looks from now on, until `stop`. */
  readonly start: () => void;
  readonly stop: () => void;
  /** Has the look going on given up, in every tab: something else wants the lock. */
  readonly giveWay: () => void;
  /** Looks at once when the person came back while it could not; asked once a sync is over. */
  readonly lookIfOwed: () => void;
  /** Has the looks expect the folder as a full sync left it. */
  readonly leftAs: (snapshot: FolderSnapshot | undefined) => void;
  /**
   * Has the looks expect `paths` as synced in `base`, and the rest as
   * before: what another program changed is still found, and as soon.
   */
  readonly leftSynced: (base: MirrorBase, paths: readonly string[]) => void;
};

/** The looks at one Local Copy's folder, in this tab. */
export const folderLooks = (options: FolderLooksOptions): FolderLooks => {
  const { sharedName, events } = options;
  /** Tells the other tabs that one wants the lock, so a look holding it is given up. */
  const wanted = new BroadcastChannel(sharedName);
  /** The folder as the last sync left it; a look that sees it otherwise found a change. */
  let lastLocal: FolderSnapshot | undefined;
  /** The folder as the last look saw it, changed and maybe still changing. */
  let settling: FolderSnapshot | undefined;
  /** The look going on now, and how to give it up; `settle` as `look` takes it. */
  let looking: { readonly settle: boolean; readonly giveUp: AbortController } | undefined;
  const giveUpLook = () => looking?.giveUp.abort();
  /** Whether the person came back to Kushi and the look that calls for is not done yet. */
  let lookOwed = false;
  /** How long the last look not given up took (ms). */
  let lookTook = 0;

  /**
   * Looks at the folder for changes made outside Kushi, and tells when it
   * finds some. With `settle`, as when polling, it tells of a change only once two
   * looks in a row see the same folder: a folder another program moves one
   * file at a time is then one folder move, not one per file (as
   * `kushi sync --watch`). Coming back to Kushi tells at once. A look given
   * up saw nothing: what it was looking for is left to the next.
   */
  const look = async (settle: boolean) => {
    if (!options.mayLook() || looking !== undefined || lastLocal === undefined) return;
    const giveUp = new AbortController();
    looking = { settle, giveUp };
    let seen: FolderSnapshot | undefined;
    // Listing saves the hash cache into the folder: it runs under the same
    // lock as a sync, so no other writer sees the folder mid-write.
    await options.exclusively(async () => {
      const folder = await options.folder();
      if (folder === undefined || giveUp.signal.aborted) return;
      const began = performance.now();
      seen = await snapshotOf({ ...folder, list: () => folder.list(giveUp.signal) });
      if (seen !== undefined) lookTook = performance.now() - began;
    });
    looking = undefined;
    if (giveUp.signal.aborted) return;
    if (!settle) lookOwed = false;
    const sending = options.aboutToSend();
    const by = settle ? "look" : "return";
    const looked = (changed: boolean) => {
      if (seen !== undefined) options.looked?.(by, lookTook, changed);
    };
    if (seen === undefined || sameSnapshot(seen, lastLocal, sending)) {
      looked(false);
      settling = undefined;
      return;
    }
    if (settle && !sameSnapshot(seen, settling, sending)) {
      looked(false);
      settling = seen;
      return;
    }
    looked(true);
    options.changed(by);
  };

  /** Whether this tab is the one that looks at the folder now and then. */
  let leading = false;
  let lookTimer: ReturnType<typeof setTimeout> | undefined;
  /** Has the next look now and then come, counting from now, when this tab is the one to do it. */
  const lookLater = () => {
    clearTimeout(lookTimer);
    if (!leading) return;
    lookTimer = setTimeout(
      () => void look(true).then(afterLook),
      nextLookDelay(options.lookEvery, lookTook),
    );
  };
  const afterLook = () => {
    lookLater();
    lookIfOwed();
  };

  /**
   * Looks for what changed while the person was away, once no sync runs. A
   * look now and then going on may be past what changed: it is given up.
   */
  const lookIfOwed = () => {
    if (!lookOwed || !options.mayLook() || lastLocal === undefined) return;
    if (looking === undefined) void look(false).then(afterLook);
    else if (looking.settle) giveUpLook();
  };

  /**
   * Has this tab look at the folder now and then once no other tab with the
   * Local Copy open does: the one holding the lock, apart from the syncs',
   * looks for all of them. Gives what hands it over.
   */
  const lead = () => {
    const asking = new AbortController();
    const { promise: over, resolve: handOver } = Promise.withResolvers<void>();
    void fromPromise(
      () =>
        navigator.locks.request(`${sharedName} look`, { signal: asking.signal }, async () => {
          if (asking.signal.aborted) return;
          leading = true;
          lookLater();
          await over;
        }),
      // No longer asking.
      () => undefined,
    );
    return () => {
      asking.abort();
      leading = false;
      clearTimeout(lookTimer);
      handOver();
    };
  };

  let started = false;
  /** Stops leading, or asking to; undefined while it does neither. */
  let stopLeading: (() => void) | undefined;
  /**
   * Asks to lead once this tab can look, a sync having got through: before
   * that, one leading would only keep the others from looking.
   */
  const leadOnceAble = () => {
    if (started && lastLocal !== undefined) stopLeading ??= lead();
  };

  const comingBack = () => {
    lookOwed = true;
    lookIfOwed();
    options.cameBack();
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") comingBack();
  };

  return {
    start: () => {
      if (started) return;
      started = true;
      leadOnceAble();
      wanted.addEventListener("message", giveUpLook);
      events?.addEventListener("focus", comingBack);
      events?.addEventListener("visibilitychange", onVisibilityChange);
    },
    stop: () => {
      started = false;
      stopLeading?.();
      stopLeading = undefined;
      wanted.removeEventListener("message", giveUpLook);
      events?.removeEventListener("focus", comingBack);
      events?.removeEventListener("visibilitychange", onVisibilityChange);
    },
    giveWay: () => {
      giveUpLook();
      wanted.postMessage("wanted");
    },
    lookIfOwed,
    leftAs: (snapshot) => {
      lastLocal = snapshot;
      settling = undefined;
      leadOnceAble();
    },
    leftSynced: (base, paths) => {
      if (lastLocal !== undefined) lastLocal = withSynced(lastLocal, base, paths);
      if (settling !== undefined) settling = withSynced(settling, base, paths);
    },
  };
};
