// Runs in every file of the `browser` project, before the file itself
// (`setupFiles` in scripts/test-projects.ts).
import { beforeEach } from "vitest";
import { page, server } from "vitest/browser";

// Test files that run one after another in the same browser page share its
// localStorage, so a setting one leaves behind (the sidebar showing the file
// tree) would reach the next file's first test. Clearing before each test,
// not after, holds whatever ran before. This hook runs before a file's own
// `beforeEach`, so settings made there stay.
beforeEach(() => {
  localStorage.clear();
});

// A test that made the window narrow (`showOnPhone` in app/testing.tsx)
// leaves the next one the size every test starts at.
beforeEach(async () => {
  const { width, height } = server.config.browser.viewport;
  if (innerWidth !== width || innerHeight !== height) await page.viewport(width, height);
});
