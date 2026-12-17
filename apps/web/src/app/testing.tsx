import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { VaultSource } from "../adapters/vault-source.ts";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import type { Fetch } from "@kushi/core/sync/http-server-vault.ts";
import { createAppRouter } from "./router.tsx";

const rendered: Root[] = [];

/**
 * Renders the whole app at `path` with `vaultSource`, on an in-memory
 * history instead of the real location (docs/agents/testing.md). Pass a
 * `clock` (`createManualClock`) to control when autosave writes.
 */
export const renderApp = async (
  path: string,
  vaultSource: VaultSource,
  options: { readonly clock?: Clock } = {},
) => {
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    vaultSource,
    ...options,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  rendered.push(root);
  await act(async () => {
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  return { container, router };
};

/** The address the app is at, decoded, as the address bar shows it. */
export const addressOf = (router: ReturnType<typeof createAppRouter>): string =>
  decodeURIComponent(router.state.location.pathname);

/**
 * Unmounts every app `renderApp` rendered and empties the page, so no
 * listener an app left on `window` or `document` reaches the next test.
 */
export const unmountApps = (): void => {
  act(() => {
    for (const root of rendered.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
};

/**
 * `fetch` that also writes each request, and the status it got, to `log`:
 * `GET <url>` when it is sent, `200 <url>` once it is answered.
 */
export const loggingFetch =
  (fetch: Fetch, log: string[]): Fetch =>
  async (url, init) => {
    log.push(`${init.method} ${url}`);
    const response = await fetch(url, init);
    log.push(`${response.status} ${url}`);
    return response;
  };

/**
 * Where signing in to a Kushi server stands, to poll for with
 * `toEqual(expect.objectContaining({ redirects: 1 }))`: unlike
 * `toMatchObject`, its diff prints every field. Besides how often the app sent
 * the browser to the server, it carries what the sign-in form shows, what
 * has focus and the requests in `requests` (see `loggingFetch`), so that a
 * sign-in that never redirects says in the failure's diff whether the form
 * was sent, what it was sent with, and where it stopped (#174).
 */
export const signInProgress = (redirects: readonly string[], requests: readonly string[]) => {
  const form = document.querySelector<HTMLFormElement>("form.server-connect");
  const focused = document.activeElement;
  return {
    redirects: redirects.length,
    address: form?.querySelector("input")?.value,
    busy: form?.querySelector("button")?.disabled,
    problem: document.querySelector('[role="alert"]')?.textContent ?? undefined,
    focused:
      focused instanceof HTMLButtonElement ? `BUTTON ${focused.textContent}` : focused?.tagName,
    requests: [...requests],
  };
};

/** Fires beforeunload; says whether the page asked the browser to confirm leaving. */
export const asksToConfirmLeaving = (): boolean => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
