/**
 * Whether the sidebar is open, kept in localStorage so the app opens the
 * way it was left. Open the first time (AppShell in docs/design-system.md).
 */
import { useCallback, useState } from "react";
import { readSetting, writeSetting } from "../storage/local-settings.ts";

const SIDEBAR_STORAGE_KEY = "kushi-sidebar";

/** The stored state; open when nothing is stored or storage is unavailable. */
const storedOpen = (): boolean => readSetting(SIDEBAR_STORAGE_KEY) !== "closed";

const storeOpen = (open: boolean): void =>
  writeSetting(SIDEBAR_STORAGE_KEY, open ? "open" : "closed");

/** The sidebar's state and a way to flip it, remembered across loads. */
export const useSidebarOpen = (): readonly [boolean, () => void] => {
  const [open, setOpen] = useState(storedOpen);
  const toggle = useCallback(() => {
    setOpen((was) => {
      storeOpen(!was);
      return !was;
    });
  }, []);
  return [open, toggle];
};
