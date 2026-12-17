import { fromPromise } from "@kushi/core/lib/result/index.ts";
import type { ServiceWorkerPort } from "./updater.ts";

/**
 * The browser could not load, update, or activate the service worker, e.g.
 * offline. There is nothing the viewer can do about it here: the app keeps
 * running the version it has, and the version panel's reset is the way out.
 */
class ServiceWorkerUnavailable {
  readonly _tag = "ServiceWorkerUnavailable";
  constructor(readonly cause: unknown) {}
}
const unavailable = (cause: unknown) => new ServiceWorkerUnavailable(cause);

/**
 * The real service worker, through vite-plugin-pwa's `virtual:pwa-register`
 * in prompt mode: a new version waits until `activateWaiting`, then the page
 * reloads once it takes over. The module is loaded on `register`, so dev
 * builds, which have no service worker, never pull it in.
 */
export const pwaServiceWorker = (): ServiceWorkerPort => {
  let registration: ServiceWorkerRegistration | undefined;
  let activate: (() => Promise<void>) | undefined;
  return {
    register: ({ onWaiting }) => {
      void fromPromise(import("virtual:pwa-register"), unavailable).then((loaded) => {
        if (loaded._tag === "Err") return;
        activate = loaded.value.registerSW({
          immediate: true,
          onNeedRefresh: onWaiting,
          onRegisteredSW: (_url, registered) => {
            registration = registered;
          },
        });
      });
    },
    checkForUpdate: async () => {
      if (registration === undefined) return;
      await fromPromise(registration.update(), unavailable);
    },
    activateWaiting: () => {
      if (activate !== undefined) void fromPromise(activate(), unavailable);
    },
  };
};
