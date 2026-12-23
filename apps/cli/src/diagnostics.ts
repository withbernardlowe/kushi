// The CLI's Diagnostic Log (診斷紀錄, ADR 0019): what `kushi sync` records of
// its syncs, how that is kept in the user's config folder and sent to the
// server the vault is on. The rules of keeping and sending are @kushi/core's;
// the command's part is here. None of it fails, and nothing it does is told
// to the user or changes what the command does.
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  createDiagnosticsClient,
  createOutbox,
  createRecorder,
  type DiagnosticId,
  diagnosticId,
  type EventOrigin,
  recordingFetch,
} from "@kushi/core/sync/diagnostics/index.ts";
import type { Fetch, HttpInit, HttpResponse } from "@kushi/core/sync/http-server-vault.ts";
import { createSyncLog, noSyncLog, SLOW_FILE_MS, type SyncLog } from "@kushi/core/sync/sync-log.ts";
import type { DiagnosticStore } from "./diagnostic-store.ts";
import type { Binding } from "./store.ts";

/** What the syncs of one folder are recorded with. */
export type SyncDiagnostics = {
  readonly log: SyncLog;
  /** The clock looks at the folder are timed by, in milliseconds. */
  readonly elapsed: () => number;
  /**
   * `fetch` whose requests carry the IDs the server logs too and are
   * recorded: as part of the sync `run`, or each by itself.
   */
  readonly fetch: (fetch: Fetch, run?: { readonly id: DiagnosticId | undefined }) => Fetch;
  /**
   * How to reach the vault's server: the access token in use, undefined
   * when it is known to have run out. Nothing is sent before.
   */
  readonly signedInWith: (accessToken: () => string | undefined) => void;
};

/** Records nothing: what the CLI uses when it was given none. */
export const noSyncDiagnostics: SyncDiagnostics = {
  log: noSyncLog,
  elapsed: () => 0,
  fetch: (fetch) => fetch,
  signedInWith: () => undefined,
};

/** The Diagnostic Log of one command. */
export type CliDiagnostics = {
  /**
   * Starts recording the syncs of the folder bound to the vault at `place`. A
   * command has one. Nothing is recorded when the store is kept in a vault.
   */
  readonly open: (place: Binding) => Promise<SyncDiagnostics>;
  /** Sends what waits, for a short while, before the command ends; what does not go stays. */
  readonly finish: () => Promise<void>;
  /**
   * Whether `finish` gave up on a request. A connection being made cannot be
   * given up itself: it keeps the program going until it times out.
   */
  readonly gaveUp: () => boolean;
};

/** The most a command waits at its end for what it recorded to be sent. */
export const FINISH_MS = 2_000;

export type CliDiagnosticsOptions = {
  readonly store: DiagnosticStore;
  /** The plain fetch the events are sent with. */
  readonly fetch: (
    url: string,
    init: HttpInit & { readonly signal: AbortSignal },
  ) => Promise<HttpResponse>;
  readonly environment: EventOrigin["environment"];
  /** The commit this CLI was built from. */
  readonly commit: string | undefined;
  /** The time of day, in milliseconds. */
  readonly now: () => number;
  /** A monotonic clock, in milliseconds. */
  readonly elapsed: () => number;
  /** A new random ID. */
  readonly newId: () => string;
  /** Runs `run` in `ms`, unless the program ends before: it does not keep it going. */
  readonly after: (ms: number, run: () => void) => () => void;
  /** Waits `ms`, keeping the program going, or until `signal` aborts. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
};

export const createCliDiagnostics = (options: CliDiagnosticsOptions): CliDiagnostics => {
  const { store, now, elapsed, after } = options;
  const newId = (): DiagnosticId =>
    diagnosticId(options.newId()) ?? panic("The new ID is not one.");

  /** Aborts once the command waits no longer. */
  const over = new AbortController();
  const ended = new Promise<never>((_, reject) => {
    over.signal.addEventListener("abort", () => reject(new Error("The command ends.")));
  });
  ended.catch(() => undefined);

  let accessToken: () => string | undefined = () => undefined;
  /**
   * Whether the last request of a sync reached the server. While they do not,
   * nothing is sent: a connection being made cannot be given up, and keeps
   * the program going until it times out.
   */
  let reached = true;
  const noting =
    (fetch: Fetch): Fetch =>
    (url, init) => {
      const sent = fetch(url, init);
      void sent.then(
        () => {
          reached = true;
        },
        () => {
          reached = false;
        },
      );
      return sent;
    };
  const client = createDiagnosticsClient({
    // Whatever becomes of the request, it is not waited for once the command ends.
    fetch: (url, init) =>
      Promise.race([options.fetch(url, { ...init, signal: over.signal }), ended]),
    accessToken: async () => (reached ? accessToken() : undefined),
    now,
  });
  const outbox = createOutbox({
    buffer: store.events,
    exclusively: store.exclusively,
    after,
    post: client.post,
    pathKey: async (server, vault) => {
      const kept = await store.readKey({ server, vault });
      if (kept !== undefined) return kept;
      const key = await client.pathKey(server, vault);
      if (key !== undefined && key !== "forbidden" && key !== "unsupported") {
        await store.writeKey({ server, vault }, key);
      }
      return key;
    },
  });
  let log: SyncLog | undefined;
  let gaveUp = false;

  return {
    open: async (place) => {
      if (await store.inVault().catch(() => true)) return noSyncDiagnostics;
      const device = await store.device().catch(newId);
      const recorder = createRecorder({
        clock: { now, elapsed },
        newId,
        origin: () => ({
          source: "cli",
          environment: options.environment,
          commit: diagnosticId(options.commit),
          device,
        }),
        write: (event) => outbox.keep(event, place),
      });
      outbox.openVault(place);
      log = createSyncLog({ recorder, vault: diagnosticId(place.vault), elapsed, after });
      return {
        log,
        elapsed,
        fetch: (fetch, run) =>
          recordingFetch(noting(fetch), {
            recorder,
            newId,
            operation: run?.id,
            fileWithin: run === undefined ? undefined : { ms: SLOW_FILE_MS, elapsed },
          }),
        signedInWith: (token) => {
          accessToken = token;
        },
      };
    },
    finish: async () => {
      if (log === undefined) return;
      log.flush();
      const sent = new AbortController();
      void options.sleep(FINISH_MS, sent.signal).then(() => {
        gaveUp = !sent.signal.aborted;
        over.abort();
      });
      await outbox.send();
      sent.abort();
      outbox.stop();
    },
    gaveUp: () => gaveUp,
  };
};
