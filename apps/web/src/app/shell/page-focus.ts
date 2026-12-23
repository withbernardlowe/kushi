import { useRouter } from "@tanstack/react-router";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { isWithin, type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import { inPhoneLayout } from "./phone-layout.ts";

/** Whether the focus is on something still on screen: a name to be typed, an open dialog. */
export const hasFocusOnScreen = (): boolean => {
  const { activeElement } = document;
  return (
    activeElement !== null &&
    activeElement !== document.body &&
    activeElement.checkVisibility({ visibilityProperty: true })
  );
};

/** Puts the focus on `target`, one that cannot have it by itself too, and scrolls nothing. */
const giveFocus = (target: HTMLElement): void => {
  // Only what cannot have the focus by itself: a button given it would leave the Tab order.
  if (target.tabIndex < 0) target.tabIndex = -1;
  target.focus({ preventScroll: true });
};

/**
 * Puts the focus on `target`, its page's heading, say, unless the focus is
 * on something still on screen (`hasFocusOnScreen`). Without
 * it, a page put away would take the focus with it, and a screen reader
 * would say nothing of the new one.
 */
export const focusOnPage = (target: HTMLElement | null | undefined): void => {
  if (target === null || target === undefined || hasFocusOnScreen()) return;
  giveFocus(target);
};

/**
 * Puts the focus on `target`, and brings it into view for someone using the
 * keyboard; someone using the mouse stays where they were looking.
 */
export const focusAndShow = (
  target: HTMLElement,
  /** Whether the keyboard is used; what the browser makes of it, when left out. */
  byKey?: boolean,
): void => {
  giveFocus(target);
  if (byKey ?? target.matches(":focus-visible")) target.scrollIntoView({ block: "nearest" });
};

/**
 * For the heading of a page: in the phone layout, where a page takes the
 * whole screen, the focus goes to it as the page opens.
 */
export const useHeadingFocus = <Heading extends HTMLElement>(): RefObject<Heading | null> => {
  const heading = useRef<Heading>(null);
  useEffect(() => {
    if (inPhoneLayout()) focusOnPage(heading.current);
  }, []);
  return heading;
};

/**
 * In the phone layout, has the top bar (`bar`) let go of the focus as another
 * page opens: its buttons stay from one note to the next, but the focus goes
 * to the new page (`useHeadingFocus`). An address only put in place of the
 * last, as when the note open is renamed, is no other page.
 */
export const useTopBarLetsGo = (bar: RefObject<HTMLElement | null>): void => {
  const { history } = useRouter();
  useEffect(
    () =>
      history.subscribe(({ action }) => {
        if (action.type === "REPLACE" || !inPhoneLayout()) return;
        const { activeElement } = document;
        if (activeElement instanceof HTMLElement && bar.current?.contains(activeElement) === true) {
          activeElement.blur();
        }
      }),
    [history, bar],
  );
};

/**
 * The row in `page` that led to `path`, in the note list or on a folder page:
 * the note's or the folder's own, or that of the folder it is somewhere in.
 */
export const rowTo = (page: Element, path: NotePath): HTMLElement | undefined =>
  Array.from(page.querySelectorAll<HTMLElement>("[data-note-path], [data-entry-path]")).find(
    ({ dataset }) => {
      const shown = parseNotePath(dataset["notePath"] ?? dataset["entryPath"] ?? "");
      return shown._tag === "Ok" && isWithin(path, shown.value);
    },
  );

/** Whether `element` is wholly in view in what it scrolls in. */
const inView = (element: Element, scroller: Element): boolean => {
  const { top, bottom } = element.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return top >= view.top && bottom <= view.bottom;
};

/**
 * The focus as the phone layout's list page (`page`) comes and goes: back
 * from a note it goes to that note's row, or to the page's heading when the
 * row is not in view. The list stays where it was scrolled to.
 */
export const useListFocus = (
  page: RefObject<HTMLElement | null>,
  /** Whether the list page shows now. */
  shown: boolean,
  /** The note open now. */
  note: NotePath | undefined,
): void => {
  const lastNote = useRef<NotePath | undefined>(undefined);
  useEffect(() => {
    if (note !== undefined) lastNote.current = note;
  }, [note]);
  useLayoutEffect(() => {
    const element = page.current;
    if (!shown || element === null) return undefined;
    const row = lastNote.current === undefined ? undefined : rowTo(element, lastNote.current);
    const scroller = row?.closest(".sidebar-body");
    const rowShown = row !== undefined && scroller instanceof Element && inView(row, scroller);
    focusOnPage(rowShown ? row : element.querySelector("h1"));
    return () => {
      // Told now: a row that goes with the focus on it would take it back, and scroll to itself.
      const { activeElement } = document;
      if (activeElement instanceof HTMLElement && element.contains(activeElement)) {
        activeElement.blur();
      }
    };
  }, [page, shown]);
};
