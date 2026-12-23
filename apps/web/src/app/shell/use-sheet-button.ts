import { type RefObject, useRef, useState } from "react";
import { usePhoneLayout } from "./phone-layout.ts";

/**
 * How a button opens a Bottom Sheet (底部面板, docs/design-system.md) in the
 * phone layout, where a computer has a popover (`useMenuButton`). While
 * `inSheet`, spread `sheetButtonProps` on the button and, while `sheetOpen`,
 * render a `BottomSheet` with `sheetProps`. Put `button` on the button in
 * both layouts, so that it stays the same one as the window crosses 720px;
 * it is `given` when who renders the button needs it too.
 */
export const useSheetButton = (given?: RefObject<HTMLButtonElement | null>) => {
  const inSheet = usePhoneLayout();
  const own = useRef<HTMLButtonElement>(null);
  const button = given ?? own;
  const [sheetOpen, setSheetOpen] = useState(false);
  // Out of the phone layout with the sheet open: it is gone, and stays gone when back.
  if (sheetOpen && !inSheet) setSheetOpen(false);

  return {
    /** Whether the button opens a sheet now, not a popover. */
    inSheet,
    sheetOpen,
    button,
    sheetButtonProps: {
      "aria-haspopup": "dialog",
      "aria-expanded": sheetOpen,
      onClick: () => setSheetOpen(true),
    },
    sheetProps: { opener: button, onClose: () => setSheetOpen(false) },
  } as const;
};
