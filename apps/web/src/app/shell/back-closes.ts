import { type HistoryLocation, type RouterHistory, useRouteContext } from "@tanstack/react-router";
import { useEffectEvent, useLayoutEffect } from "react";
import { usePhoneLayout } from "./phone-layout.ts";

/**
 * Has the system's back (Android's button, iPhone's swipe, the browser's ‹)
 * close what is open over the page, such as a Bottom Sheet (底部面板,
 * docs/design-system.md), instead of leaving the page.
 *
 * What is open puts one entry on the history, at the same address; back
 * takes it off, and that closes it. Closed any other way, the entry is taken
 * off for it. Android's Chrome closes a modal dialog on back by itself and
 * leaves the history alone, which is that other way; Safari has nothing of
 * the kind, so the entry is what works everywhere.
 */
export type BackCloses = {
  /**
   * Something opened that back closes, with `close`. Returns what to call
   * once it is closed, whatever closed it; calling it again does nothing.
   */
  readonly opened: (close: () => void) => () => void;
};

/** How many things were open when a history entry was made; in the entry's state. */
const DEPTH = "kushiOpenOverPage";

const depthOf = (state: object): number => {
  const depth: unknown = Reflect.get(state, DEPTH);
  return typeof depth === "number" ? depth : 0;
};

/** The index of the page `location` is at: of its own entry, whatever is open over it. */
export const pageIndexOf = ({ state }: HistoryLocation): number =>
  // oxlint-disable-next-line eslint/no-underscore-dangle -- the name is the router's.
  state.__TSR_index - depthOf(state);

/**
 * Gives `history` a `BackCloses`. From then on, a `push` or `replace` while
 * something is open closes it first and waits for its entry to be gone, so a
 * page opened from a sheet comes right after the page the sheet was on. The
 * entries are kept from those subscribed to `history`: to the router they
 * would be pages opened, and it scrolls to the top for those.
 */
export const backClosesOn = (history: RouterHistory): BackCloses => {
  const { push, replace, subscribe } = history;
  /** The `close` of each thing open, the last opened last. */
  const open: { readonly close: () => void }[] = [];
  /** Navigations waiting for the entries to be gone. */
  const waiting: (() => void)[] = [];
  /** Going back over entries nothing is open for; the browser does it later. */
  let leaving = false;
  /** The browser's own scroll restoration, while an entry is there. */
  let scrollRestoration: ScrollRestoration | undefined =
    depthOf(history.location.state) > 0 ? "auto" : undefined;

  let restoring: ReturnType<typeof setTimeout> | undefined;
  /** Hands scrolling back to the browser, once the history is at the page's own entry. */
  const restoreScrolling = (): void => {
    clearTimeout(restoring);
    if (scrollRestoration === undefined || depthOf(history.location.state) > 0) return;
    window.history.scrollRestoration = scrollRestoration;
    scrollRestoration = undefined;
  };

  /** Brings the history's entries in line with what is open, then lets a navigation through. */
  const settle = (): void => {
    if (leaving) return;
    const depth = depthOf(history.location.state);
    if (depth > open.length) {
      leaving = true;
      // The router writes its entries a moment later; back must find them there.
      history.flush();
      history.go(open.length - depth);
      return;
    }
    const navigate = waiting.shift();
    if (navigate !== undefined) {
      restoreScrolling();
      navigate();
      settle();
      return;
    }
    if (depth < open.length) {
      // Coming back to the page's own entry must not scroll it: it did not go
      // anywhere, and what was chosen in the sheet may have scrolled it since.
      if (depth === 0) {
        clearTimeout(restoring);
        scrollRestoration ??= window.history.scrollRestoration;
        window.history.scrollRestoration = "manual";
      }
      // The router puts entries made at once together into one: write the page's first.
      history.flush();
      // What the page's entry says of the page is as true of this one.
      push(history.location.href, { ...history.location.state, [DEPTH]: depth + 1 });
      settle();
      return;
    }
    // Not at once: Safari scrolls only after it has told of coming back.
    if (depth === 0) restoring = setTimeout(restoreScrolling);
  };

  /** The page of the entry the history is at: its own entry's index, and its address. */
  const pageNow = () => ({
    index: pageIndexOf(history.location),
    href: history.location.href,
  });
  let shown = pageNow();
  /** Whether what is heard now is only an entry of what is open. */
  let quiet = false;

  const onHistory = (action: { readonly type: string }) => {
    if (action.type === "PUSH" || action.type === "REPLACE") return;
    // Unless it is `settle` that went back, back closes what the entries gone stood for.
    if (!leaving) {
      for (const { close } of open.splice(depthOf(history.location.state))) close();
    }
    leaving = false;
    // Forward onto an entry whose sheet is long closed: off it again.
    settle();
  };
  subscribe(({ action }) => {
    const last = shown;
    shown = pageNow();
    const samePage =
      action.type !== "REPLACE" && shown.index === last.index && shown.href === last.href;
    onHistory(action);
    // Set last: `onHistory` may have moved the history on, and that was heard on the way.
    quiet = samePage;
  });
  history.subscribe = (listener) =>
    subscribe((heard) => {
      if (!quiet) listener(heard);
    });

  const afterClosing = (navigate: () => void): void => {
    for (const { close } of open.splice(0)) close();
    waiting.push(navigate);
    settle();
  };
  const nothingOpen = () => !leaving && open.length === 0 && depthOf(history.location.state) === 0;
  history.push = (path, state, options) => {
    if (nothingOpen()) {
      restoreScrolling();
      push(path, state, options);
      return;
    }
    // To the page the sheet is on: it is there already.
    afterClosing(() => (path === history.location.href ? replace : push)(path, state, options));
  };
  history.replace = (path, state, options) => {
    if (nothingOpen()) replace(path, state, options);
    else afterClosing(() => replace(path, state, options));
  };
  // The page was loaded again with a sheet open.
  settle();

  return {
    opened: (close) => {
      const entry = { close };
      open.push(entry);
      settle();
      return () => {
        const index = open.indexOf(entry);
        if (index === -1) return;
        open.splice(index, 1);
        settle();
      };
    },
  };
};

/**
 * In the phone layout, has the system's back run `close` for as long as the
 * component is there and `open`: what is always there and opened by its
 * props says when. A computer's back leaves the page, as it always has. All
 * that opens over the page uses it: sheets, dialogs, search.
 */
export const useBackCloses = (close: () => void, open = true): void => {
  const { backCloses } = useRouteContext({ from: "__root__" });
  const closable = usePhoneLayout() && open;
  const onBack = useEffectEvent(close);
  useLayoutEffect(
    () => (closable ? backCloses.opened(() => onBack()) : undefined),
    [backCloses, closable],
  );
};
