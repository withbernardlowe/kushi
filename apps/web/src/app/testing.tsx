import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { expect, onTestFinished } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Diagnostics } from "../adapters/diagnostics.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import type { ThumbnailCache } from "../adapters/thumbnail-cache.ts";
import type { VaultSource } from "../adapters/vault-source.ts";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { Fetch } from "@kushi/core/sync/http-server-vault.ts";
import { reactErrors } from "./react-errors.ts";
import { createAppRouter } from "./router.tsx";
import { storeSidebarView } from "./vault/sidebar-view.ts";

const rendered: Root[] = [];

/**
 * The trusted pointer presses that reached this page since the last
 * `unmountApps`: `<type> <target> @<x>,<y>`. Playwright reports a click as
 * done when none of its events reach the page, so a click that went nowhere
 * shows here as missing (#174).
 */
const pointerLog: string[] = [];

const describeTarget = (target: EventTarget | null): string => {
  if (!(target instanceof Element)) return target === window ? "window" : "document";
  const text = target instanceof HTMLButtonElement ? ` ${target.textContent}` : "";
  return `${target.tagName}${text}`;
};

for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
  window.addEventListener(
    type,
    (event) => {
      if (!event.isTrusted || !(event instanceof MouseEvent)) return;
      const at = `${Math.round(event.clientX)},${Math.round(event.clientY)}`;
      pointerLog.push(`${event.type} ${describeTarget(event.target)} @${at}`);
    },
    { capture: true },
  );
}

/**
 * Renders the whole app at `path` with `vaultSource`, on an in-memory
 * history instead of the real location (docs/agents/testing.md), in strict
 * mode as `main.tsx` renders it, so effects run twice as in `pnpm dev`. Pass a
 * `clock` (`createManualClock`) to control when autosave writes, and a
 * `thumbnailCache` to keep the thumbnails (縮圖) from one render to the next.
 * With `diagnostics` the app records to it, as `main.tsx` has it do.
 */
export const renderApp = async (
  path: string,
  vaultSource: VaultSource,
  options: {
    readonly clock?: Clock;
    readonly thumbnailCache?: ThumbnailCache;
    readonly diagnostics?: Diagnostics;
  } = {},
) => {
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    vaultSource,
    ...options,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(
    container,
    options.diagnostics === undefined ? {} : reactErrors(options.diagnostics),
  );
  rendered.push(root);
  await act(async () => {
    root.render(
      <StrictMode>
        <RouterProvider router={router} />
      </StrictMode>,
    );
    await router.load();
  });
  return { container, router };
};

/**
 * Renders the app at `path` with a vault of these files (筆記庫) open, the
 * first the last modified, all of them today.
 */
export const openVaultOf = async (files: readonly string[], path = "/") => {
  const clock = createManualClock(new Date(2026, 11, 10, 22, 0));
  const vault = createMemoryVault({ name: "筆記庫", files: {} }, () => clock.now().getTime());
  for (const [index, file] of files.entries()) {
    vault.writeOutside(file, "原本的\n", new Date(2026, 11, 10, 21, -index));
  }
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  const { router } = await renderApp(path, source, { clock });
  return { vault, router };
};

/**
 * Makes the window a phone's, 390×844 unless told otherwise, for the rest of
 * the test: narrow enough for the phone layout. The next test starts on a
 * computer's window again (test-setup.ts).
 */
export const showOnPhone = (width = 390, height = 844): Promise<void> =>
  page.viewport(width, height);

/** Makes the window as wide as a computer's again, within a test. */
export const showOnComputer = (): Promise<void> => page.viewport(1280, 800);

/**
 * Has a phone's keyboard cover the window but its top `visibleHeight`, for
 * the rest of the test, as iPhone and Android's Chrome do: the window keeps
 * its size and only the visual viewport shrinks, moved down by `top` where
 * the browser scrolled it to what is typed in. A browser that makes the
 * window itself smaller is `showOnPhone(390, visibleHeight)`.
 */
export const showKeyboard = async (visibleHeight: number, top = 0): Promise<void> => {
  const viewport = window.visualViewport ?? panic("no visual viewport");
  const tell = () => act(() => void viewport.dispatchEvent(new Event("resize")));
  Object.defineProperties(viewport, {
    height: { configurable: true, value: visibleHeight },
    offsetTop: { configurable: true, value: top },
  });
  onTestFinished(() => {
    // The browser's own again, from the prototype.
    Reflect.deleteProperty(viewport, "height");
    Reflect.deleteProperty(viewport, "offsetTop");
    tell();
  });
  tell();
};

/**
 * Gives the window the safe areas (安全區) of a phone with a notch and a
 * home bar, for the rest of the test: what CSS otherwise reads from
 * `env(safe-area-inset-*)`, which no browser lets a page set.
 */
export const showSafeAreas = (insets: {
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
}): void => {
  const { style } = document.documentElement;
  for (const [edge, inset] of Object.entries(insets)) {
    style.setProperty(`--safe-${edge}`, `${inset}px`);
    onTestFinished(() => void style.removeProperty(`--safe-${edge}`));
  }
};

/**
 * Whether `element` is all in the part of the window a phone's keyboard
 * leaves (`showKeyboard`), and a tap in its middle would reach it.
 */
export const canBeTapped = (element: Element): boolean => {
  const { top, bottom, left, right } = element.getBoundingClientRect();
  const visible = window.visualViewport ?? panic("no visual viewport");
  const inSight = top >= visible.offsetTop && bottom <= visible.offsetTop + visible.height;
  const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  return inSight && element.contains(hit);
};

/**
 * Makes the pointer a finger (`pointer: coarse`) for the rest of the test,
 * for the touch sizes, which do not depend on the width. Chromium only:
 * mark the test `runIf(inChromium)`.
 */
export const emulateTouchScreen = async (): Promise<void> => {
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true });
  onTestFinished(async () => {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
  });
};

/** Sends one touch event with a finger at `point`, or none left. Chromium only. */
const sendTouch = async (type: "touchStart" | "touchMove" | "touchEnd", point?: Point) => {
  // The tests run in an iframe; CDP counts from the page around it.
  const frame = window.frameElement?.getBoundingClientRect();
  const touchPoints =
    point === undefined ? [] : [{ x: (frame?.x ?? 0) + point.x, y: (frame?.y ?? 0) + point.y }];
  await cdp().send("Input.dispatchTouchEvent", { type, touchPoints });
};

/** A finger put down at `from`, moved to `to` in steps and lifted. Chromium only. */
export const touchDrag = async (from: Point, to: Point): Promise<void> => {
  await sendTouch("touchStart", from);
  for (const share of [0.1, 0.25, 0.5, 0.75, 1]) {
    await sendTouch("touchMove", {
      x: from.x + (to.x - from.x) * share,
      y: from.y + (to.y - from.y) * share,
    });
  }
  await sendTouch("touchEnd");
};

/** A finger put down at `point` and lifted, after `heldMs` when it rests there. Chromium only. */
export const touchTap = async (point: Point, heldMs = 0): Promise<void> => {
  await sendTouch("touchStart", point);
  if (heldMs > 0) await new Promise((resolve) => setTimeout(resolve, heldMs));
  await sendTouch("touchEnd");
};

/** A point in the window, as `getBoundingClientRect` counts. */
type Point = { readonly x: number; readonly y: number };

/** The text of each element `selector` matches, in the page's order. */
export const textsOf = (selector: string): (string | null)[] =>
  Array.from(document.querySelectorAll(selector), (element) => element.textContent);

/**
 * The preview (預覽) each row of the note list shows, by the note's name; ""
 * while it is not read.
 */
export const previewsShown = (): Record<string, string> =>
  Object.fromEntries(
    Array.from(document.querySelectorAll(".note-list-row"), (row) => [
      row.querySelector(".note-list-name")?.textContent ?? "",
      row.querySelector(".note-list-preview")?.textContent ?? "",
    ]),
  );

/** The breadcrumb's button for the folder `name`. */
export const segment = (name: string) =>
  page.getByRole("button", { name: `打開${name}的選單`, exact: true });

/** The window gets the focus back, as when the person comes back to Kushi: the vault is listed again. */
export const comeBack = () => window.dispatchEvent(new Event("focus"));

/** The names on the path to the filter folder (篩選目錄), 全部 first. */
export const filterPathShown = () => textsOf('nav[aria-label="目前所在"] button');

/** The row of filter chips (篩選鈕) that go down to a subfolder. */
export const subfolderChips = () => page.getByRole("list", { name: /^(第一層|往下一層)$/ });

/** The filter chip that goes down to the subfolder `name`. */
export const subfolderChip = (name: string) =>
  subfolderChips().getByRole("button", { name, exact: true });

/**
 * Has the sidebar show the file tree (目錄樹) in the vaults of these names, as
 * this device remembers it, for tests that work in the tree; the sidebar
 * shows the note list otherwise. Clearing localStorage forgets it.
 */
export const showFileTreeIn = (...vaultNames: readonly string[]): void => {
  for (const name of vaultNames) storeSidebarView(name, "folders");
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
  pointerLog.length = 0;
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
 * was sent, what it was sent with, and where it stopped (#174). `pointer`,
 * `pageFocused` and `button` (the 登入 button's box on screen) tell a click
 * that reached the page somewhere else from one that never reached it.
 */
export const signInProgress = (redirects: readonly string[], requests: readonly string[]) => {
  const form = document.querySelector<HTMLFormElement>("form.server-connect");
  const focused = document.activeElement;
  const box = form?.querySelector("button")?.getBoundingClientRect();
  return {
    redirects: redirects.length,
    address: form?.querySelector("input")?.value,
    busy: form?.querySelector("button")?.disabled,
    problem: document.querySelector('[role="alert"]')?.textContent ?? undefined,
    focused:
      focused instanceof HTMLButtonElement ? `BUTTON ${focused.textContent}` : focused?.tagName,
    requests: [...requests],
    pointer: [...pointerLog],
    pageFocused: document.hasFocus(),
    button:
      box === undefined
        ? undefined
        : `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}`,
  };
};

/** Fires beforeunload; says whether the page asked the browser to confirm leaving. */
export const asksToConfirmLeaving = (): boolean => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

/**
 * The vault menu's button: the open vault's name at the top of the sidebar,
 * the sidebar's one button that opens something (`aria-expanded`), open or not.
 */
export const vaultMenuButton = () => {
  const sidebar = page.getByRole("complementary");
  return sidebar
    .getByRole("button", { expanded: false })
    .or(sidebar.getByRole("button", { expanded: true }));
};

/** Chooses `item` in the vault menu (離線存取…, 活動紀錄, 切換筆記庫…). */
export const chooseInVaultMenu = async (item: string): Promise<void> => {
  await userEvent.click(vaultMenuButton());
  await userEvent.click(page.getByRole("menuitem", { name: item, exact: true }));
};

/** Opens the command palette on ⌘P or Ctrl+P, and waits for the focus in its box. */
export const openCommandPalette = async (): Promise<void> => {
  await userEvent.keyboard("{ControlOrMeta>}p{/ControlOrMeta}");
  await expect.element(page.getByRole("dialog", { name: "命令面板" })).toBeVisible();
  await expect.element(page.getByRole("combobox")).toHaveFocus();
};

/** The rows the open quick switcher or command palette lists, by name. */
export const paletteRows = (): (string | null)[] =>
  Array.from(
    document.querySelectorAll("dialog[open] [role=option] .quick-switcher-name"),
    (name) => name.textContent,
  );

/** `vault`, with each read of a note, from `hold` on, held until the test lets them all go. */
export const withHeldReads = (vault: MemoryVault) => {
  const held: (() => void)[] = [];
  let holding = false;
  const heldVault: MemoryVault = {
    ...vault,
    readNote: async (path) => {
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      return vault.readNote(path);
    },
  };
  return {
    vault: heldVault,
    hold: () => {
      holding = true;
    },
    heldReads: () => held.length,
    releaseReads: () => {
      holding = false;
      for (const release of held.splice(0)) release();
    },
  };
};
