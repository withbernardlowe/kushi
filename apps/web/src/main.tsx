import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { VaultSource } from "./adapters/vault-source.ts";
import { indexedDbHandleMemory } from "./adapters/handle-memory.ts";
import { localVaultSource } from "./adapters/local-vault-source.ts";
import { createAppRouter } from "./app/router.tsx";
import { fetchDeployedCommit } from "./app/update/deployed-version.ts";
import { pwaServiceWorker } from "./app/update/pwa-service-worker.ts";
import { UpdaterContext } from "./app/update/update-context.ts";
import { createUpdater } from "./app/update/updater.ts";
import { watchForUpdates } from "./app/update/watch.ts";
import { panic } from "@kushi/core/lib/result/index.ts";

const root = document.querySelector("#root") ?? panic("index.html has no #root element");

// `pnpm dev` has no service worker, so nothing to update.
const updater = import.meta.env.PROD
  ? createUpdater({
      serviceWorker: pwaServiceWorker(),
      fetchLatestCommit: fetchDeployedCommit,
    })
  : undefined;
if (updater !== undefined) watchForUpdates(updater.check);

/**
 * Local mode in the browser's own window. Under `pnpm dev`, `?fake-vault=`
 * opens the app on the in-memory sample vault instead (docs/agents/testing.md).
 */
const vaultSource = async (): Promise<VaultSource> => {
  const fake = import.meta.env.DEV ? new URLSearchParams(location.search).get("fake-vault") : null;
  if (fake === null) {
    return localVaultSource(
      { showDirectoryPicker: window.showDirectoryPicker?.bind(window) },
      indexedDbHandleMemory(),
    );
  }
  const { devVaultSource } = await import("./app/vault/dev-vault-source.ts");
  return devVaultSource(fake);
};

createRoot(root).render(
  <StrictMode>
    <UpdaterContext value={updater}>
      <RouterProvider router={createAppRouter({ vaultSource: await vaultSource() })} />
    </UpdaterContext>
  </StrictMode>,
);
