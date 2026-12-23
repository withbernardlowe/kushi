import type { RootOptions } from "react-dom/client";
import type { Diagnostics } from "../adapters/diagnostics.ts";

/**
 * What a React root does with the errors of rendering: they are recorded,
 * those a boundary caught (as the router's, which shows its own page) too,
 * and still go to the console, as React does on its own.
 */
export const reactErrors = (diagnostics: Diagnostics): RootOptions => {
  const caught = (error: unknown) => {
    diagnostics.caught(error, "react");
    // oxlint-disable-next-line no-console -- React's own handlers, which these replace, print it
    console.error(error);
  };
  return { onUncaughtError: caught, onCaughtError: caught, onRecoverableError: caught };
};
