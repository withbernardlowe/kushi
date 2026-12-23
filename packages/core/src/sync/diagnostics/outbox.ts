// What a device recorded, on its way out: kept in its buffer a moment after
// it is recorded, then sent to the server the open vault is on, a batch at a
// time. Which storage, which requests and which clock are the platform's, so
// the app and the CLI send by the same rules. Nothing here fails: what cannot
// be sent waits in the buffer.
import { nextRetryDelay } from "../retry-delay.ts";
import { type DiagnosticEvent, hasPaths, type SentEvent, sentEvent } from "./event.ts";
import type { EventBuffer, KeptEvent, VaultPlace } from "./event-buffer.ts";
import { diagnosticId } from "./field.ts";
import { BATCH_EVENTS, batchesOf, isMarker } from "./limits.ts";
import type { PathKey } from "./path-token.ts";

/**
 * How a batch was answered: `taken`; `refused` as it is, so that sending it
 * again would change nothing; `forbidden` for this vault, and only for it, as
 * this device may not read it (any more); `unsupported` by a server from
 * before the Diagnostic Log; `failed`, which may go better later.
 */
export type PostOutcome = "taken" | "refused" | "forbidden" | "unsupported" | "failed";

/** A vault's key as it was answered; undefined when it could not be had, which may go better later. */
export type PathKeyOutcome = PathKey | "forbidden" | "unsupported" | undefined;

/**
 * How sending went: everything that may go was `sent`; there is nowhere to
 * send (`idle`); its turn could not be had (`busy`); or as for a `PostOutcome`.
 * What is of a vault that is not open and may not be read waits, and is no
 * failure: it may stay so for good.
 */
export type SendOutcome = "sent" | "idle" | "busy" | "unsupported" | "failed";

/** An event is written to the buffer this long after it was recorded, with those that follow. */
const WRITE_AFTER_MS = 1_000;
/** A vault that opens has what waits for its server sent this long after. */
const FIRST_SEND_MS = 5_000;
/** An event recorded is sent this long after at most, with those that follow. */
const SEND_EVERY_MS = 60_000;
/** A request without an answer for this long failed. */
const ANSWER_WITHIN_MS = 30_000;
/** The most events held in memory for the vault that opens to claim. */
const UNCLAIMED_MOST = 500;

export type OutboxOptions = {
  readonly buffer: EventBuffer;
  /** Runs `run` in `ms`; gives what cancels it. */
  readonly after: (ms: number, run: () => void) => () => void;
  /**
   * Runs `run` while nothing else that shares the buffer sends from it, such
   * as another tab, as soon as that is so; gives undefined, not running it,
   * when that cannot be told.
   * Meanwhile only events for `server` are read and removed.
   */
  readonly exclusively: <T>(run: () => Promise<T>, server: string) => Promise<T | undefined>;
  /** Sends one batch of events of the vault `vault` to `server`. */
  readonly post: (
    server: string,
    vault: string,
    events: readonly SentEvent[],
  ) => Promise<PostOutcome>;
  /** The key of `vault` for path tokens. */
  readonly pathKey: (server: string, vault: string) => Promise<PathKeyOutcome>;
};

export type Outbox = {
  /** Keeps `event`, about the vault at `place`, or without one about the vault that is open. */
  readonly keep: (event: DiagnosticEvent, place?: VaultPlace) => void;
  /**
   * Tells that the vault at `place` is open now: its server is the one sent
   * to, and what was recorded before any vault was open is about it.
   */
  readonly openVault: (place: VaultPlace) => void;
  /** Writes what was recorded to the buffer, not waiting for more. */
  readonly flush: () => Promise<void>;
  /** Sends everything recorded so far that may go, not waiting for the next time. */
  readonly send: () => Promise<SendOutcome>;
  /** Forgets that sending failed before: the next failure waits as the first does. */
  readonly forgetFailures: () => void;
  /** Writes and sends nothing on its own any more. */
  readonly stop: () => void;
};

const keptAs = (event: DiagnosticEvent, { server, vault }: VaultPlace): KeptEvent => ({
  event: { ...event, vault: event.vault ?? diagnosticId(vault) },
  server,
});

export const createOutbox = (options: OutboxOptions): Outbox => {
  const { buffer, after } = options;
  let open: VaultPlace | undefined;
  /** Recorded, and not written to the buffer yet. */
  let unwritten: KeptEvent[] = [];
  /** Recorded before any vault was open. In the buffer they stay on this device. */
  let unclaimed: KeptEvent[] = [];
  /**
   * Problem markers (問題標記) for a server that the storage refused. The
   * person was given their code, so they are sent from here while it runs.
   */
  let refused: readonly KeptEvent[] = [];
  let writing: Promise<void> = Promise.resolve();
  let cancelWrite: (() => void) | undefined;
  let cancelSend: (() => void) | undefined;
  let retryDelay: number | undefined;
  /** The servers that do not have the Diagnostic Log. */
  const unsupported = new Set<string>();

  /** Runs `run` after the writes before it. Even a defect in it only loses what it wrote. */
  const write = (run: () => Promise<void>): void => {
    writing = writing.then(run).catch(() => undefined);
  };

  const flush = (): Promise<void> => {
    cancelWrite?.();
    cancelWrite = undefined;
    const kept = unwritten;
    unwritten = [];
    if (kept.length > 0) {
      write(async () => {
        if (await buffer.add(kept).catch(() => false)) return;
        const markers = kept.filter((each) => each.server !== undefined && isMarker(each.event));
        refused = [...refused, ...markers];
      });
    }
    return writing;
  };

  const sendIn = (ms: number): void => {
    cancelSend?.();
    cancelSend = after(ms, () => void send());
  };

  /** Lets go of what was sent, or can never be. */
  const forget = async (kept: readonly KeptEvent[]): Promise<void> => {
    const gone = new Set(kept.map(({ event }) => event.id));
    refused = refused.filter(({ event }) => !gone.has(event.id));
    await buffer.remove(kept);
  };

  /** What `answer` gives, or `late` when that takes too long. */
  const inTime = <T, Late>(answer: Promise<T>, late: Late): Promise<T | Late> =>
    new Promise((resolve) => {
      const cancel = after(ANSWER_WITHIN_MS, () => resolve(late));
      void answer
        .catch(() => late)
        .then((value) => {
          cancel();
          resolve(value);
        });
    });

  /** Sends what the buffer has for `server`, whose vault `opened` is open. */
  const sendTo = async (server: string, opened: string): Promise<SendOutcome> => {
    const keys = new Map<string, PathKey | undefined>();
    /** The vaults of which nothing goes this time. */
    const forbidden = new Set<string>();
    const took = (vault: string, key: PathKeyOutcome): void => {
      if (key === "forbidden") forbidden.add(vault);
      keys.set(vault, key === "forbidden" || key === "unsupported" ? undefined : key);
    };
    // The open vault's is asked for though nothing waits: to have it offline.
    const openedKey = await inTime(options.pathKey(server, opened), undefined);
    if (openedKey === "unsupported") return "unsupported";
    took(opened, openedKey);
    const keyOf = async (vault: string): Promise<PathKey | undefined> => {
      if (!keys.has(vault)) {
        took(vault, await inTime(options.pathKey(server, vault), undefined));
      }
      return keys.get(vault);
    };
    let held = openedKey === undefined;
    const failed = () => held || forbidden.has(opened);
    /** Sends what of `page` may go; gives how it was answered when nothing more is to be sent. */
    const sendPage = async (
      page: readonly DiagnosticEvent[],
    ): Promise<"unsupported" | "failed" | undefined> => {
      for (const [vault, events] of Map.groupBy(page, (event) => event.vault)) {
        // Of no vault: there is nowhere to send it. What is kept for a server always has one.
        if (vault === undefined) {
          await forget(events.map((event) => ({ event, server })));
          continue;
        }
        if (forbidden.has(vault)) continue;
        const key = events.some(hasPaths) ? await keyOf(vault) : undefined;
        if (forbidden.has(vault)) continue;
        const ready = events.filter((event) => key !== undefined || !hasPaths(event));
        held ||= ready.length < events.length;
        for (const batch of batchesOf(
          ready.map((event) => ({ event, server, sent: sentEvent(event, key) })),
        )) {
          const outcome = await inTime(
            options.post(
              server,
              vault,
              batch.map(({ sent }) => sent),
            ),
            "failed",
          );
          if (outcome === "unsupported" || outcome === "failed") return outcome;
          if (outcome === "forbidden") {
            forbidden.add(vault);
            break;
          }
          await forget(batch);
        }
      }
      return undefined;
    };
    const here = refused.filter((each) => each.server === server).map(({ event }) => event);
    const stopped = await sendPage(here);
    if (stopped !== undefined) return stopped;
    let last: DiagnosticEvent | undefined;
    for (;;) {
      const page = await buffer.read(server, BATCH_EVENTS, last);
      if (page.length === 0) return failed() ? "failed" : "sent";
      last = page.at(-1);
      const stoppedAt = await sendPage(page);
      if (stoppedAt !== undefined) return stoppedAt;
    }
  };

  const sendOnce = async (): Promise<SendOutcome> => {
    cancelSend?.();
    cancelSend = undefined;
    await flush();
    const place = open;
    if (place?.server === undefined) return "idle";
    const { server, vault } = place;
    if (unsupported.has(server)) return "unsupported";
    const outcome = (await options.exclusively(() => sendTo(server, vault), server)) ?? "busy";
    if (outcome === "unsupported") unsupported.add(server);
    retryDelay = nextRetryDelay(retryDelay, outcome === "failed");
    if (retryDelay !== undefined) sendIn(retryDelay);
    else if (outcome === "busy") sendIn(SEND_EVERY_MS);
    return outcome;
  };

  let sending: Promise<SendOutcome> | undefined;
  let sendingNext: Promise<SendOutcome> | undefined;
  const send = (): Promise<SendOutcome> => {
    if (sending === undefined) {
      sending = sendOnce()
        .catch((): SendOutcome => "failed")
        .finally(() => {
          sending = undefined;
        });
      return sending;
    }
    // What is recorded meanwhile may be too late for the one going on.
    sendingNext ??= sending.then(() => {
      sendingNext = undefined;
      return send();
    });
    return sendingNext;
  };

  return {
    keep: (event, place = open) => {
      const kept = keptAs(event, place ?? {});
      unwritten.push(kept);
      if (place === undefined && unclaimed.length < UNCLAIMED_MOST) unclaimed.push(kept);
      cancelWrite ??= after(WRITE_AFTER_MS, () => void flush());
      if (
        kept.server !== undefined &&
        kept.server === open?.server &&
        !unsupported.has(kept.server)
      ) {
        cancelSend ??= after(SEND_EVERY_MS, () => void send());
      }
    },
    openVault: (place) => {
      open = place;
      const claimed = unclaimed;
      unclaimed = [];
      if (place.server === undefined) return;
      if (claimed.length > 0) {
        void flush();
        write(async () => {
          await buffer.remove(claimed);
          await buffer.add(claimed.map(({ event }) => keptAs(event, place)));
        });
      }
      if (retryDelay === undefined) sendIn(FIRST_SEND_MS);
    },
    flush,
    send,
    forgetFailures: () => {
      retryDelay = undefined;
    },
    stop: () => {
      cancelWrite?.();
      cancelSend?.();
      cancelWrite = undefined;
      cancelSend = undefined;
    },
  };
};
