import { createContext } from "react";
import type { Updater } from "./updater.ts";

/** The app's updater; undefined without a service worker, as under `pnpm dev` and in tests. */
export const UpdaterContext = createContext<Updater | undefined>(undefined);
