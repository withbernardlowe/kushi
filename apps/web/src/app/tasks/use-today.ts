import { useCallback, useSyncExternalStore } from "react";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import { type Day, localDay, nextMidnight } from "@kushi/core/core/tasks/index.ts";

/**
 * The local day it is, kept up to date for as long as it is shown: it
 * changes at midnight, and when the person comes back, since a timer waits
 * while the tab or the device sleeps and the time zone may have changed.
 */
export const useToday = (clock: Clock): Day => {
  const subscribe = useCallback(
    (onChange: () => void) => {
      let cancel = () => {};
      const check = () => {
        cancel();
        const now = clock.now();
        cancel = clock.after(nextMidnight(now).getTime() - now.getTime(), check);
        onChange();
      };
      check();
      window.addEventListener("focus", check);
      document.addEventListener("visibilitychange", check);
      return () => {
        cancel();
        window.removeEventListener("focus", check);
        document.removeEventListener("visibilitychange", check);
      };
    },
    [clock],
  );
  return useSyncExternalStore(subscribe, () => localDay(clock.now()));
};
