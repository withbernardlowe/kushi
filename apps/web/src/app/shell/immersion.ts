import { type RefObject, useCallback, useEffect, useState } from "react";

/**
 * Immersion (沉浸, AppShell in docs/design-system.md): typing in `area`
 * fades the top bar out; moving the mouse brings it back. Whether the
 * sidebar is open does not matter: the sidebar never fades. Also returns a
 * way to bring the top bar back, for focus moving into it.
 */
export const useImmersion = (
  area: RefObject<HTMLElement | null>,
): readonly [boolean, () => void] => {
  const [immersed, setImmersed] = useState(false);

  useEffect(() => {
    const element = area.current;
    if (element === null) return undefined;
    // An IME's first key starts a composition before any input.
    const immerse = () => setImmersed(true);
    // Browsers also send mousemove when the page moves under a still mouse
    // (scrolling, layout); only a mouse that moved counts.
    let last: { readonly x: number; readonly y: number } | undefined;
    const onMouseMove = (event: MouseEvent) => {
      const moved = last === undefined || last.x !== event.screenX || last.y !== event.screenY;
      last = { x: event.screenX, y: event.screenY };
      if (moved) setImmersed(false);
    };
    element.addEventListener("beforeinput", immerse);
    element.addEventListener("compositionstart", immerse);
    document.addEventListener("mousemove", onMouseMove);
    return () => {
      element.removeEventListener("beforeinput", immerse);
      element.removeEventListener("compositionstart", immerse);
      document.removeEventListener("mousemove", onMouseMove);
    };
  }, [area]);

  const reveal = useCallback(() => setImmersed(false), []);
  return [immersed, reveal];
};
