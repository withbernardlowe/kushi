import { createBrowserHistory, createRouter, type RouterHistory } from "@tanstack/react-router";
import { type Diagnostics, noDiagnostics } from "../adapters/diagnostics.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import { memoryThumbnailCache, type ThumbnailCache } from "../adapters/thumbnail-cache.ts";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import { routeTree } from "./routeTree.gen.ts";
import { createStartup, type Startup } from "./startup.ts";
import { type BackCloses, backClosesOn } from "./shell/back-closes.ts";
import { type ListEntry, listEntryOn } from "./shell/list-entry.ts";

/** What every route can reach: how the app gets its vault, where time comes from, what this device keeps, where what the app does is recorded, how starting it goes, what the system's back closes, and the way back to the list page. */
export type AppRouterContext = {
  readonly vaultSource: VaultSource;
  readonly clock: Clock;
  readonly thumbnailCache: ThumbnailCache;
  readonly diagnostics: Diagnostics;
  readonly startup: Startup;
  readonly backCloses: BackCloses;
  readonly listEntry: ListEntry;
};

/** Time from the browser's timers. */
const browserClock: Clock = {
  now: () => new Date(),
  after: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

/**
 * The app's router. Without a history it uses the browser's location;
 * tests pass `createMemoryHistory` so they never touch `window.location`,
 * a fake vault source so they never open a real folder, and a manual clock
 * (`createManualClock`) when they need autosave's timing. The thumbnails
 * (縮圖) are kept in memory unless it is given a cache that outlives the page,
 * and nothing is recorded unless it is given a Diagnostic Log (診斷紀錄).
 */
export const createAppRouter = (options: {
  readonly vaultSource: VaultSource;
  readonly history?: RouterHistory;
  readonly clock?: Clock;
  readonly thumbnailCache?: ThumbnailCache;
  readonly diagnostics?: Diagnostics;
}) => {
  const history = options.history ?? createBrowserHistory();
  const backCloses = backClosesOn(history);
  const diagnostics = options.diagnostics ?? noDiagnostics;
  return createRouter({
    routeTree,
    context: {
      vaultSource: options.vaultSource,
      clock: options.clock ?? browserClock,
      thumbnailCache: options.thumbnailCache ?? memoryThumbnailCache(),
      diagnostics,
      startup: createStartup(diagnostics.recorder),
      backCloses,
      listEntry: listEntryOn(history),
    },
    history,
  });
};

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
