import { useSyncExternalStore } from "react";

/**
 * The phone layout (手機版面, MobileShell in docs/design-system.md) is for a
 * window narrower than `compact-width`; CSS asks with the same query. On the
 * screen only: a narrow sheet of paper is not a phone. Touch sizes are asked
 * for apart, with `pointer: coarse`, in CSS.
 */
const query = matchMedia("screen and (width < 720px)");

const subscribe = (onChange: () => void) => {
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/** Whether the app is in the phone layout at this moment, for what is done once. */
export const inPhoneLayout = (): boolean => query.matches;

/** Whether the app is in the phone layout now; renders again as the width crosses it. */
export const usePhoneLayout = (): boolean => useSyncExternalStore(subscribe, inPhoneLayout);
