import { fromPromise, gen, type AsyncResult } from "@kushi/core/lib/result/index.ts";

/** The browser refused to drop the service worker or its caches. */
export class ResetFailed {
  readonly _tag = "ResetFailed";
  constructor(readonly cause: unknown) {}
}

/**
 * The last resort when the app is stuck on an old version: unregisters every
 * service worker, deletes everything in Cache Storage (the app's files and
 * fonts), then reloads, so the page comes straight from the network.
 * localStorage and IndexedDB, where the viewer's own data lives, are left alone.
 */
export const resetApp = (reload: () => void): AsyncResult<void, ResetFailed> =>
  gen(async function* () {
    const registrations = yield* await fromPromise(
      () => navigator.serviceWorker.getRegistrations(),
      (cause) => new ResetFailed(cause),
    );
    yield* await fromPromise(
      Promise.all(registrations.map((registration) => registration.unregister())),
      (cause) => new ResetFailed(cause),
    );
    const names = yield* await fromPromise(
      () => caches.keys(),
      (cause) => new ResetFailed(cause),
    );
    yield* await fromPromise(
      Promise.all(names.map((name) => caches.delete(name))),
      (cause) => new ResetFailed(cause),
    );
    reload();
  });
