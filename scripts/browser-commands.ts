// Custom commands for the browser tests (vitest.config.ts registers them).
// They run in Node, on Playwright's side, where `page` is reachable, so they
// work the same in every browser Playwright drives, unlike CDP. The tests
// call them through the helpers in apps/web/src/editor/view/testing.ts.
import type { BrowserCommand } from "vitest/node";
import { createLock } from "./lock.ts";

/** A modifier key held while a mouse button changes, as Playwright names it. */
export type MouseModifier = "Alt" | "Control" | "Meta" | "Shift";

/**
 * One mouse action at a point in the test frame's coordinates, the ones
 * `getBoundingClientRect` gives inside the test. apps/web/src/editor/view/testing.ts
 * declares the same type for the tests' side (a DOM file cannot import this
 * one); change both together.
 */
export type MouseAction = {
  readonly type: "down" | "move" | "up" | "click";
  readonly x: number;
  readonly y: number;
  readonly modifiers?: readonly MouseModifier[];
};

/**
 * Moves the mouse to the point, then presses, releases, or clicks the left
 * button if asked, holding `modifiers` for that action only. The test page sits in an
 * iframe, so the point is shifted by the iframe's place in the page.
 */
const mouse: BrowserCommand<[action: MouseAction]> = async (context, action) => {
  const frame = await context.iframe.owner().boundingBox();
  if (frame === null) throw new Error("the test iframe is not rendered");
  const { keyboard, mouse: pointer } = context.page;
  const modifiers = action.modifiers ?? [];
  for (const key of modifiers) await keyboard.down(key);
  await pointer.move(frame.x + action.x, frame.y + action.y);
  if (action.type === "down" || action.type === "click") await pointer.down();
  if (action.type === "up" || action.type === "click") await pointer.up();
  for (const key of modifiers.toReversed()) await keyboard.up(key);
};

/**
 * The real clipboard is one for the whole browser, and test files run at
 * once, so a test that writes it and reads it back takes this lock for the
 * whole of it. Every test file talks to this one Node process, which is why
 * the lock lives here. Tests take it through `withClipboard` in
 * apps/web/src/editor/view/testing.ts.
 */
const clipboard = createLock();

/** Waits until no other test holds the clipboard, takes it, and gives back the token to release it. */
const lockClipboard: BrowserCommand = () => clipboard.acquire();

/** Releases the clipboard taken with `token`. */
const unlockClipboard: BrowserCommand<[token: number]> = (_context, token) => {
  clipboard.release(token);
};

export const browserCommands = { mouse, lockClipboard, unlockClipboard };
