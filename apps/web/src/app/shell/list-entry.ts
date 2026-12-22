import type { RouterHistory } from "@tanstack/react-router";
import { pageIndexOf } from "./back-closes.ts";

/** The way back to the list page (清單頁, MobileShell in docs/design-system.md). */
export type ListEntry = {
  /**
   * Goes to the list page: back to its last entry on the history, however
   * many notes were opened since, so that going back and forth never makes
   * the history longer. With no such entry (a note opened from its address)
   * the list page takes the place of the page open now.
   */
  readonly goToList: () => void;
};

/** The index of the last list page before an entry; in the entry's state, so it outlives a reload. */
const LIST_AT = "kushiListAt";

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
  const withList = (state: unknown, listAt: number | undefined) => ({
    ...(typeof state === "object" ? state : {}),
    ...(listAt === undefined ? {} : { [LIST_AT]: listAt }),
  });

  history.push = (path, state, options) => {
    // As the browser does for a link to the page it is on. The router would
    // too, but for the state it did not make.
    if (path === history.location.href) {
      history.replace(path, state, options);
      return;
    }
    const onList = history.location.pathname === "/";
    push(path, withList(state, onList ? pageIndexOf(history.location) : listBefore()), options);
  };
  history.replace = (path, state, options) => replace(path, withList(state, listBefore()), options);

  /** Going back, which the browser does later: a second press must not go twice as far. */
  let going = false;
  history.subscribe(() => {
    going = false;
  });

  return {
    goToList: () => {
      const listAt = listBefore();
      if (going || history.location.pathname === "/") return;
      if (listAt === undefined) {
        history.replace("/");
        return;
      }
      going = true;
      history.go(listAt - pageIndexOf(history.location));
    },
  };
};
