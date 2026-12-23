import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createDiagnostics } from "./adapters/diagnostics.ts";
import type { VaultSource } from "./adapters/vault-source.ts";
import { indexedDbHandleMemory } from "./adapters/handle-memory.ts";
import { OAUTH_CALLBACK_PATH, withKushiServer } from "./adapters/kushi-server-source.ts";
import { localVaultSource } from "./adapters/local-vault-source.ts";
import { indexedDbThumbnailCache } from "./adapters/thumbnail-cache.ts";
import { reactErrors } from "./app/react-errors.ts";
import { createAppRouter } from "./app/router.tsx";
import { readSetting, writeSetting } from "./app/storage/local-settings.ts";
import { fetchDeployedCommit } from "./app/update/deployed-version.ts";
import { pwaServiceWorker } from "./app/update/pwa-service-worker.ts";
import { UpdaterContext } from "./app/update/update-context.ts";
import { createUpdater } from "./app/update/updater.ts";
import { watchForUpdates } from "./app/update/watch.ts";
import { panic } from "@kushi/core/lib/result/index.ts";

const root = document.querySelector("#root") ?? panic("index.html has no #root element");

// First, so that an exception anywhere after is recorded (診斷紀錄).
const diagnostics = createDiagnostics({
  environment: import.meta.env.PROD ? import.meta.env.VITE_ENVIRONMENT : "development",
  commit: import.meta.env.VITE_COMMIT,
  fetch: (url, init) => fetch(url, init),
  settings: { read: readSetting, write: writeSetting },
});
diagnostics.start();

// `pnpm dev` has no service worker, so nothing to update.
const updater = import.meta.env.PROD
  ? createUpdater({
      serviceWorker: pwaServiceWorker(),
      fetchLatestCommit: fetchDeployedCommit,
    })
  : undefined;
if (updater !== undefined) watchForUpdates(updater.check);

/**
 * The query a Kushi server sent the browser back with after signing in,
 * taken off the address so the app starts at `/` and a reload does not
 * send the code again.
 */
const signInCallback = (): string | undefined => {
  if (location.pathname !== OAUTH_CALLBACK_PATH) return undefined;
  const query = location.search;
  history.replaceState(null, "", "/");
  return query;
};

/**
 * Local mode in the browser's own window, and remote mode on a Kushi
 * server. Under `pnpm dev`, `?fake-vault=` opens the app on the in-memory
 * sample vault instead (docs/agents/testing.md).
 */
const vaultSource = async (): Promise<VaultSource> => {
  const fake = import.meta.env.DEV ? new URLSearchParams(location.search).get("fake-vault") : null;
  if (fake === null) {
    const picker = { showDirectoryPicker: window.showDirectoryPicker?.bind(window) };
    const local = localVaultSource(picker, indexedDbHandleMemory());
    return withKushiServer(local, {
      appOrigin: location.origin,
      fetch: (url, init) => fetch(url, init),
      settings: { read: readSetting, write: writeSetting },
      redirect: (url) => location.assign(url),
      callback: signInCallback(),
      picker,
      diagnostics,
    });
  }
  const { devVaultSource } = await import("./app/vault/dev-vault-source.ts");
  return devVaultSource(fake);
};

createRoot(root, reactErrors(diagnostics)).render(
  <StrictMode>
    <UpdaterContext value={updater}>
      <RouterProvider
        router={createAppRouter({
          vaultSource: await vaultSource(),
          thumbnailCache: indexedDbThumbnailCache(),
          diagnostics,
        })}
      />
    </UpdaterContext>
  </StrictMode>,
);
