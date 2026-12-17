import { useSyncExternalStore } from "react";
import { initialUpdaterState, type Updater, type UpdaterState } from "./updater.ts";
const ignore = (): (() => void) => () => {};

/** The updater's state, re-rendering on change; a quiet state without an updater (pnpm dev). */
export const useUpdaterState = (updater: Updater | undefined): UpdaterState =>
  useSyncExternalStore(
    updater?.subscribe ?? ignore,
    updater?.getState ?? (() => initialUpdaterState),
  );
