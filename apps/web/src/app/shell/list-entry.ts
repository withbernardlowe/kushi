import type { RouterHistory } from "@tanstack/react-router";
import { pageIndexOf } from "./back-closes.ts";

/** The ways back up the phone layout's pages, to the list page (清單頁, MobileShell in docs/design-system.md). */
export type ListEntry = {
  /**
   * Goes to the list page: back to its last entry on the history, however
   * many notes were opened since, so that going back and forth never makes
   * the history longer. With no such entry (a note opened from its address)
   * the list page takes the place of the page open now.
   */
  readonly goToList: () => void;
  /**
   * Goes up to the page at `href`, a folder page (目錄頁): back to it when the
   * page open now was opened from it; otherwise it takes this one's place.
   * Either way the history is no longer than it was, and nothing before
   * Kushi is reached.
   */
  readonly goUpTo: (href: string) => void;
};

/** The index of the last list page before an entry; in the entry's state, so it outlives a reload. */
const LIST_AT = "kushiListAt";

/** The address of the page an entry's was opened from, the entry right before; in the entry's state too. */
const OPENED_FROM = "kushiOpenedFrom";

/** Whether two addresses in the app are the same, however each is encoded. */
const sameAddress = (a: string, b: string): boolean =>
  new URL(a, location.origin).href === new URL(b, location.origin).href;

/**
 * Gives `history` a `ListEntry`. From then on each entry made knows where
 * the list page before it is. Give it the history after `backClosesOn` has
 * had it: what is open over the page has its own entries.
 */
export const listEntryOn = (history: RouterHistory): ListEntry => {
  const { push, replace } = history;

  /** Where the last list page before the page open now is. */
  const listBefore = (): number | undefined => {
    const index: unknown = Reflect.get(history.location.state, LIST_AT);
    return typeof index === "number" ? index : undefined;
  };
  /** The address of the page the one open now was opened from. */
  const openedFrom = (): string | undefined => {
    const href: unknown = Reflect.get(history.location.state, OPENED_FROM);
    return typeof href === "string" ? href : undefined;
  };
  const withPlace = (state: unknown, listAt: number | undefined, from: string | undefined) => ({
    ...(typeof state === "object" ? state : {}),
    ...(listAt === undefined ? {} : { [LIST_AT]: listAt }),
    ...(from === undefined ? {} : { [OPENED_FROM]: from }),
  });

  history.push = (path, state, options) => {
    // As the browser does for a link to the page it is on. The router would
    // too, but for the state it did not make.
    if (path === history.location.href) {
      history.replace(path, state, options);
      return;
    }
    const onList = history.location.pathname === "/";
    const listAt = onList ? pageIndexOf(history.location) : listBefore();
    push(path, withPlace(state, listAt, history.location.href), options);
  };
  history.replace = (path, state, options) =>
    replace(path, withPlace(state, listBefore(), openedFrom()), options);

  /** Going back, which the browser does later: a second press must not go twice as far. */
  let going = false;
  history.subscribe(() => {
    going = false;
  });

  const goBackTo = (index: number) => {
    going = true;
    history.go(index - pageIndexOf(history.location));
  };

  return {
    goToList: () => {
      const listAt = listBefore();
      if (going || history.location.pathname === "/") return;
      if (listAt === undefined) {
        history.replace("/");
        return;
      }
      goBackTo(listAt);
    },
    goUpTo: (href) => {
      if (going || sameAddress(href, history.location.href)) return;
      const from = openedFrom();
      if (from !== undefined && sameAddress(href, from)) {
        goBackTo(pageIndexOf(history.location) - 1);
      } else history.replace(href);
    },
  };
};
