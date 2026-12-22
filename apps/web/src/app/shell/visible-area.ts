import { useLayoutEffect } from "react";

/**
 * Keeps `--visible-height` and `--visible-top` (tokens.css) at the part of
 * the window that can be seen, above a phone's keyboard, for CSS to lay out
 * in: how high it is, and how far below the window's top it starts. A
 * browser either makes the whole window smaller for the keyboard (Android's
 * may) or only its visual viewport, which iPhone also moves down to what is
 * typed in; the visual viewport tells of both. Zoomed in with two fingers,
 * the page is laid out as it was: what is seen then is not for the layout.
 */
export const useVisibleArea = (): void => {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (viewport === null) return undefined;
    const { style } = document.documentElement;
    const update = () => {
      const zoomed = viewport.scale > 1.01;
      style.setProperty("--visible-height", `${viewport.height * viewport.scale}px`);
      style.setProperty("--visible-top", zoomed ? "0px" : `${viewport.offsetTop}px`);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      style.removeProperty("--visible-height");
      style.removeProperty("--visible-top");
    };
  }, []);
};
