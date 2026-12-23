import { type RefObject, useLayoutEffect, useState } from "react";

/** Where a page says the name of the file it shows: the note name, or the heading of a file it cannot open. */
const NAME = ".note-name, .main-hint-name";

/** What has scrolled away under the top bar (頂列的內容, AppShell in docs/design-system.md). */
export type PageScroll = {
  /** The page is scrolled at all. */
  readonly scrolled: boolean;
  /**
   * The file's name on the page is all above the top bar's lower edge, or
   * the page is a sentence (找不到筆記) that does not say it. False until
   * there is a page to tell from.
   */
  readonly nameGone: boolean;
};

const measure = (main: HTMLElement, topBar: HTMLElement): PageScroll => {
  const name = main.querySelector(NAME);
  return {
    // An iPhone's page pulled down past its top is scrolled to less than 0.
    scrolled: window.scrollY > 0,
    nameGone:
      name === null
        ? main.querySelector(".main-hint") !== null
        : name.getBoundingClientRect().bottom <= topBar.getBoundingClientRect().bottom,
  };
};

/**
 * How far the page in `main` has scrolled under `topBar`: as it scrolls, and
 * as another page, a rename or the window's size changes what is where.
 */
export const usePageScroll = (
  main: RefObject<HTMLElement | null>,
  topBar: RefObject<HTMLElement | null>,
): PageScroll => {
  const [state, setState] = useState<PageScroll>({ scrolled: false, nameGone: false });
  useLayoutEffect(() => {
    const page = main.current;
    const bar = topBar.current;
    if (page === null || bar === null) return undefined;
    const update = () => {
      const next = measure(page, bar);
      // The same object while nothing changes, so scrolling draws nothing again.
      setState((last) =>
        last.scrolled === next.scrolled && last.nameGone === next.nameGone ? last : next,
      );
    };
    update();
    // What is on the page changes its height, or, as short as the last, only what is in it.
    const resized = new ResizeObserver(update);
    resized.observe(page);
    resized.observe(bar);
    const replaced = new MutationObserver(update);
    replaced.observe(page, { childList: true });
    window.addEventListener("scroll", update, { passive: true });
    return () => {
      resized.disconnect();
      replaced.disconnect();
      window.removeEventListener("scroll", update);
    };
  }, [main, topBar]);
  return state;
};
