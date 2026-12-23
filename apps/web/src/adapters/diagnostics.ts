// The app's Diagnostic Log (診斷紀錄, ADR 0019): where everything in the app
// records what it did, how that is kept in the browser and sent to the Kushi
// server the open vault is on, and the exceptions nothing caught. The rules
// of keeping and sending are @kushi/core's; the browser's part is here.
import { type AsyncResult, fromPromise, panic } from "@kushi/core/lib/result/index.ts";
import {
  createDiagnosticsClient,
  createExceptionLog,
  createOutbox,
  createRecorder,
  type DiagnosticEvent,
  type DiagnosticId,
  diagnosticId,
  type EventOrigin,
  keptPathKey,
  MARKER_CODE_BYTES,
  type MarkerCode,
  markerCodeOf,
  type ExceptionSource,
  noRecorder,
  parsePathKey,
  PATH_KEY_BYTES,
  personsWords,
  type PathKey,
  type Recorder,
  recordingFetch,
  type SendOutcome,
  sentEvent,
  stackFrame,
  type VaultPlace,
} from "@kushi/core/sync/diagnostics/index.ts";
import { SLOW_FILE_MS } from "@kushi/core/sync/index.ts";
import type { Fetch } from "@kushi/core/sync/http-server-vault.ts";
import { type DiagnosticStore, indexedDbDiagnosticStore } from "./diagnostic-store.ts";
import type { TextFile } from "./download-file.ts";

/** A problem marked (問題標記) in a vault on a server. */
export type MarkedProblem = {
  readonly code: MarkerCode;
  /**
   * Whether the marker still waits on this device once it was tried to send:
   * the server cannot be reached, or does not take it now. A server from
   * before the Diagnostic Log takes none, and that is not told.
   */
  readonly waiting: Promise<boolean>;
};

/** The app's Diagnostic Log. None of it fails or throws, and nothing waits for it. */
export type Diagnostics = {
  /**
   * Records about the vault open now, or before any is, about the one that
   * opens next. What starts while one vault is open stays about it.
   */
  readonly recorder: Recorder;
  /** Records about the vault at `place`, open or not: for what works on one vault, as its sync. */
  readonly recorderFor: (place: VaultPlace) => Recorder;
  /**
   * `fetch` whose requests to a server's API are recorded, about the vault
   * at `place` or the open one, and carry the IDs the server logs too, as
   * part of `operation` when given. In a sync (`inSync`), a request for a
   * file is recorded only when it failed or took very long.
   */
  readonly fetch: (
    fetch: Fetch,
    about?: {
      readonly place?: VaultPlace;
      readonly operation?: DiagnosticId | undefined;
      readonly inSync?: boolean | undefined;
    },
  ) => Fetch;
  /** Tells that the vault at `place` is the one open now. */
  readonly openVault: (place: VaultPlace) => void;
  /**
   * How to reach the servers: the access token for the one at an origin,
   * undefined when signed in to none or another. Nothing is sent before.
   */
  readonly signedInWith: (accessToken: (server: string) => Promise<string | undefined>) => void;
  /**
   * The key of the vault at `place` for path tokens (路徑代號), as this device
   * keeps it: offline too. A server's vault has the one the server made,
   * undefined until this device got it. Local mode's (`{}`, as `placeOf`
   * gives) is made here the first time it is asked for: one for every folder,
   * as the events do not say which folder they are about.
   */
  readonly pathKey: (place: VaultPlace) => Promise<PathKey | undefined>;
  /** Records an exception nothing caught. */
  readonly caught: (error: unknown, from: ExceptionSource) => void;
  /**
   * Marks a problem (問題標記) in the open vault, with what the person wrote,
   * sent as it is; gives the marker's code at once. The marker and all that
   * was recorded before go right after, or once the server can be reached.
   */
  readonly mark: (words: string) => MarkedProblem;
  /**
   * Marks a problem in local mode, which has no server to send to: gives the
   * diagnostic file (診斷檔) for the person to hand on, named after the
   * marker's code. It holds the events that stay on this device and the
   * marker, as they would be sent, one on each line as JSON. Nothing is sent;
   * what waits for a server is about another vault, and is not in it.
   */
  readonly markInFile: (words: string) => Promise<TextFile>;
  /** Sends what is recorded so far now, where it may go. */
  readonly send: () => Promise<SendOutcome>;
  /** Listens to the window for exceptions and for when to send; gives what ends it. */
  readonly start: () => () => void;
};

const newMarkerCode = (): MarkerCode =>
  markerCodeOf(crypto.getRandomValues(new Uint8Array(MARKER_CODE_BYTES))) ??
  panic("Random bytes make a code.");

/** The most events IndexedDB can be asked for: all there are, which `BUFFER_BYTES` limits. */
const ALL = 2 ** 32 - 1;

const diagnosticFile = (
  code: MarkerCode,
  events: readonly DiagnosticEvent[],
  key: PathKey | undefined,
): TextFile => ({
  name: `kushi-diagnostics-${code}.jsonl`,
  type: "application/x-ndjson",
  text: events.map((event) => `${JSON.stringify(sentEvent(event, key))}\n`).join(""),
});

/** Records nothing and sends nothing: what the app uses when it was given none. */
export const noDiagnostics: Diagnostics = {
  recorder: noRecorder,
  recorderFor: () => noRecorder,
  fetch: (fetch) => fetch,
  openVault: () => undefined,
  signedInWith: () => undefined,
  pathKey: async () => undefined,
  caught: () => undefined,
  mark: () => ({ code: newMarkerCode(), waiting: Promise.resolve(false) }),
  markInFile: async () => diagnosticFile(newMarkerCode(), [], undefined),
  send: async () => "idle",
  start: () => () => undefined,
};

const DEVICE_KEY = "kushi-device";

const randomHex = (bytes: number): string =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** A random ID; not `randomUUID`, which a page served over plain HTTP does not have. */
const newId = (): DiagnosticId => diagnosticId(randomHex(16)) ?? panic("Hex digits are an ID.");

const newPathKey = (): PathKey =>
  parsePathKey(randomHex(PATH_KEY_BYTES)) ?? panic("Hex digits are a key.");

export type DiagnosticsOptions = {
  readonly environment: EventOrigin["environment"];
  /** The commit of this build. */
  readonly commit: string | undefined;
  /** The plain fetch the events are sent with. */
  readonly fetch: Fetch;
  /** Where this device's ID is kept; one that keeps nothing gives each page an ID of its own. */
  readonly settings: {
    readonly read: (key: string) => string | undefined;
    readonly write: (key: string, value: string | undefined) => void;
  };
  readonly store?: DiagnosticStore;
  /** The time of day, in milliseconds. */
  readonly now?: () => number;
  /** Runs something later, in milliseconds; gives what cancels it. */
  readonly after?: (ms: number, run: () => void) => () => void;
  /** The Web Lock the tabs share so that one sends at a time; tests give each device its own. */
  readonly lock?: string;
};

const browserAfter = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export const createDiagnostics = (options: DiagnosticsOptions): Diagnostics => {
  const now = options.now ?? Date.now;
  const after = options.after ?? browserAfter;
  const store = options.store ?? indexedDbDiagnosticStore({ now });
  const lock = options.lock ?? "kushi-diagnostics";

  const known = diagnosticId(options.settings.read(DEVICE_KEY));
  const device = known ?? newId();
  if (known === undefined) options.settings.write(DEVICE_KEY, device);

  let accessToken: (server: string) => Promise<string | undefined> = async () => undefined;
  const client = createDiagnosticsClient({
    fetch: options.fetch,
    accessToken: (server) => accessToken(server),
    now,
  });

  const outbox = createOutbox({
    buffer: store.events,
    after,
    exclusively: async <T>(run: () => Promise<T>): Promise<T | undefined> => {
      // Waits for its turn: what is new may be a marker, and another tab may have looked before it.
      const ran: Awaited<AsyncResult<T, undefined>> = await fromPromise(
        () => navigator.locks.request(lock, () => run()),
        () => undefined,
      );
      return ran._tag === "Ok" ? ran.value : undefined;
    },
    post: client.post,
    pathKey: keptPathKey(store, client.pathKey),
  });

  const recording = (
    place: VaultPlace | undefined,
    write = (event: DiagnosticEvent) => outbox.keep(event, place),
  ): Recorder =>
    createRecorder({
      clock: { now, elapsed: () => performance.now() },
      newId,
      origin: () => ({
        source: "app",
        environment: options.environment,
        commit: diagnosticId(options.commit),
        device,
        online: navigator.onLine,
        visible: document.visibilityState === "visible",
      }),
      write,
    });

  /** Records about the vault open now. */
  let current = recording(undefined);
  const recorder: Recorder = {
    record: (event) => current.record(event),
    start: (tag, about) => current.start(tag, about),
  };
  const exceptions = createExceptionLog({ recorder, after });

  const start = (): (() => void) => {
    const onError = (event: ErrorEvent) => {
      const error: unknown = event.error;
      exceptions.caught(error, "error", stackFrame(event.filename, event.lineno, event.colno));
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason: unknown = event.reason;
      exceptions.caught(reason, "unhandledrejection");
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") return;
      // The page may not come back: what waits goes now.
      exceptions.flush();
      void outbox.send();
    };
    const onOnline = () => {
      outbox.forgetFailures();
      void outbox.send();
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      outbox.stop();
    };
  };

  const pathKey = (place: VaultPlace): Promise<PathKey | undefined> =>
    place.server === undefined ? store.keepKey(place, newPathKey()) : store.readKey(place);

  return {
    recorder,
    recorderFor: (place) => recording(place),
    fetch: (fetch, { place, operation, inSync = false } = {}) =>
      recordingFetch(fetch, {
        recorder: place === undefined ? recorder : recording(place),
        newId,
        operation,
        fileWithin: inSync ? { ms: SLOW_FILE_MS, elapsed: () => performance.now() } : undefined,
      }),
    openVault: (place) => {
      // Counted while the vault open before was: about that one.
      exceptions.flush();
      outbox.openVault(place);
      current = recording(place);
    },
    signedInWith: (tokens) => {
      accessToken = tokens;
    },
    pathKey,
    caught: (error, from) => exceptions.caught(error, from),
    mark: (words) => {
      const code = newMarkerCode();
      // Those only counted so far are part of what went on.
      exceptions.flush();
      recorder.record({ _tag: "ProblemMarker", code, words: personsWords(words) });
      const waiting = outbox.send().then((outcome) => outcome === "failed" || outcome === "busy");
      return { code, waiting };
    },
    markInFile: async (words) => {
      const code = newMarkerCode();
      exceptions.flush();
      const here: VaultPlace = {};
      const marker: DiagnosticEvent[] = [];
      recording(here, (event) => {
        marker.push(event);
        outbox.keep(event, here);
      }).record({ _tag: "ProblemMarker", code, words: personsWords(words) });
      await outbox.flush();
      const kept = await store.events.read(here.server, ALL);
      // Not relied on to be kept: the browser may refuse storage.
      const others = kept.filter(({ id }) => !marker.some((event) => event.id === id));
      return diagnosticFile(code, [...others, ...marker], await pathKey(here));
    },
    send: outbox.send,
    start,
  };
};
