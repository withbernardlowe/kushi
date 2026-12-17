const HOUR = 60 * 60 * 1000;

/**
 * Runs `check` whenever the app comes back to the foreground, and every hour
 * while it stays open. An app opened from the home screen is usually resumed,
 * not reloaded, so without this it would never look for a new version.
 * Returns a function that stops watching.
 */
export const watchForUpdates = (check: () => Promise<void>): (() => void) => {
  const onVisibilityChange = (): void => {
    if (document.visibilityState === "visible") void check();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  const timer = setInterval(() => void check(), HOUR);
  return () => {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    clearInterval(timer);
  };
};
