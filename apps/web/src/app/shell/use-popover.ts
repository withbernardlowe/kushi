import { useCallback, useRef, useState } from "react";

/**
 * Whether a popover is open, for what opens one: put `popoverRef` on it, and
 * call `setOpen` as it tells of being toggled. Taken away while open, as when
 * the window narrows to the phone layout, it tells of nothing: it is closed.
 */
export const usePopover = () => {
  const popover = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const popoverRef = useCallback((element: HTMLDivElement | null) => {
    popover.current = element;
    if (element === null) setOpen(false);
  }, []);
  const close = useCallback(() => popover.current?.hidePopover(), []);
  return { open, setOpen, close, popover, popoverRef } as const;
};
