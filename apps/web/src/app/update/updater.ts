import { match, type AsyncResult } from "@kushi/core/lib/result/index.ts";

/** The service worker as the updater sees it; see pwa-service-worker.ts for the real one. */
export type ServiceWorkerPort = {
  /** Registers the service worker; `onWaiting` runs when a new version is installed and waits to take over. */
  readonly register: (handlers: { readonly onWaiting: () => void }) => void;
  /** Asks the server whether a newer service worker exists; settles, never rejects, when offline. */
  readonly checkForUpdate: () => Promise<void>;
  /** Lets the waiting version take over; the page reloads once it does. */
  readonly activateWaiting: () => void;
};

/** version.json could not be fetched or read, e.g. offline. */
export class LatestVersionUnreachable {
  readonly _tag = "LatestVersionUnreachable";
  constructor(readonly cause: unknown) {}
}

/** What the updater knows of the deployed version. */
export type LatestVersion =
  | { readonly _tag: "NotChecked" }
  | { readonly _tag: "Checking" }
  | { readonly _tag: "Known"; readonly commit: string }
  | { readonly _tag: "Unreachable" };

export type UpdaterState = {
  /** A new version waits to take over and the viewer should tap 更新. */
  readonly updateReady: boolean;
  readonly latest: LatestVersion;
};

export type Updater = {
  readonly getState: () => UpdaterState;
  /** Calls `listener` whenever the state changes; returns a function that stops it. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Looks for a newer version now. From the first check on, the app counts as in use. */
  readonly check: () => Promise<void>;
  /** Lets the waiting version take over (the 更新 button). */
  readonly apply: () => void;
};

export type UpdaterOptions = {
  readonly serviceWorker: ServiceWorkerPort;
  /** Short hash of the deployed build, from version.json. */
  readonly fetchLatestCommit: () => AsyncResult<string, LatestVersionUnreachable>;
};

/** Nothing found yet and nothing checked; also the state when there is no updater (pnpm dev). */
export const initialUpdaterState: UpdaterState = {
  updateReady: false,
  latest: { _tag: "NotChecked" },
};

export const createUpdater = (options: UpdaterOptions): Updater => {
  const { serviceWorker } = options;
  let state = initialUpdaterState;
  const listeners = new Set<() => void>();
  const setState = (next: UpdaterState): void => {
    state = next;
    for (const listener of listeners) listener();
  };

  // Until the updater runs a check of its own, any update was found by the
  // check the browser makes on load, before the viewer started working; it
  // takes over at once, so reloading the page is enough to get a new version.
  let inUse = false;
  serviceWorker.register({
    onWaiting: () => {
      if (inUse) setState({ ...state, updateReady: true });
      else serviceWorker.activateWaiting();
    },
  });

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    check: async () => {
      inUse = true;
      setState({ ...state, latest: { _tag: "Checking" } });
      const [latest] = await Promise.all([
        options.fetchLatestCommit(),
        serviceWorker.checkForUpdate(),
      ]);
      setState({
        ...state,
        latest: match(latest, {
          Ok: ({ value }) => ({ _tag: "Known", commit: value }),
          Err: () => ({ _tag: "Unreachable" }),
        }),
      });
    },
    apply: () => serviceWorker.activateWaiting(),
  };
};
