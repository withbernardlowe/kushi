// Test helper: a service worker the test drives by hand.
import type { ServiceWorkerPort } from "./updater.ts";

export const fakeServiceWorker = () => {
  let onWaiting = (): void => {};
  let activations = 0;
  let updateChecks = 0;
  const port: ServiceWorkerPort = {
    register: (handlers) => {
      onWaiting = handlers.onWaiting;
    },
    checkForUpdate: async () => {
      updateChecks += 1;
    },
    activateWaiting: () => {
      activations += 1;
    },
  };
  return {
    port,
    /** The browser finished installing a new version, which now waits to take over. */
    newVersionWaiting: () => onWaiting(),
    activations: () => activations,
    updateChecks: () => updateChecks,
  };
};
