import {
  createBrowserHistory,
  createMemoryHistory,
  type RouterHistory,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { backClosesOn } from "./back-closes.ts";

// The real history goes back later, not at once; both kinds must end the same.
// The browser's stays at the test page's own address, with a query added.
const here = location.pathname;
const kinds = {
  "in memory": () => createMemoryHistory({ initialEntries: [`${here}?start`] }),
  "of the browser": () => {
    window.history.pushState(null, "", `${here}?start`);
    return createBrowserHistory();
  },
};

describe.each(Object.entries(kinds))("back closes what is open, history %s", (_kind, make) => {
  const address = location.href;
  let history: RouterHistory;
  beforeEach(() => {
    window.history.scrollRestoration = "auto";
    history = make();
  });
  afterEach(() => {
    history.destroy();
    window.history.replaceState(null, "", address);
  });

  const at = () => history.location.href.replace(`${here}?`, "");
  // oxlint-disable-next-line eslint/no-underscore-dangle -- the name is the router's.
  const index = () => history.location.state.__TSR_index;

  test("back closes it and stays on the page; back again leaves the page", async () => {
    history.push(`${here}?note`);
    const back = backClosesOn(history);
    const close = vi.fn<() => void>();
    const closed = back.opened(close);
    history.flush();
    expect(at()).toBe("note");
    history.back();
    await expect.poll(() => close.mock.calls.length).toBe(1);
    closed();
    expect(at()).toBe("note");
    history.back();
    await expect.poll(at).toBe("start");
    expect(close).toHaveBeenCalledOnce();
  });

  test("closed another way, it takes its entry off, and is not closed again", async () => {
    history.push(`${here}?note`);
    const before = index();
    const back = backClosesOn(history);
    const close = vi.fn<() => void>();
    back.opened(close)();
    await expect.poll(index).toBe(before);
    await expect.poll(() => window.history.scrollRestoration).toBe("auto");
    history.back();
    await expect.poll(at).toBe("start");
    expect(close).not.toHaveBeenCalled();
  });

  test("closed and opened again at once, back closes the one open", async () => {
    const before = index();
    const back = backClosesOn(history);
    const first = vi.fn<() => void>();
    const second = vi.fn<() => void>();
    back.opened(first)();
    back.opened(second);
    await expect.poll(index).toBe(before + 1);
    history.flush();
    history.back();
    await expect.poll(() => second.mock.calls.length).toBe(1);
    expect(first).not.toHaveBeenCalled();
    expect(index()).toBe(before);
  });

  test("a page opened from it closes it, and comes right after the page it was on", async () => {
    const before = index();
    const back = backClosesOn(history);
    const close = vi.fn<() => void>();
    back.opened(close);
    history.push(`${here}?other`);
    expect(close).toHaveBeenCalledOnce();
    await expect.poll(at).toBe("other");
    expect(index()).toBe(before + 1);
    history.flush();
    history.back();
    await expect.poll(at).toBe("start");
    expect(index()).toBe(before);
  });

  test("a page opened just after it closed waits for its entry to go", async () => {
    const before = index();
    const back = backClosesOn(history);
    back.opened(() => undefined)();
    history.push(`${here}?other`);
    await expect.poll(at).toBe("other");
    expect(index()).toBe(before + 1);
  });

  test("the page it is on, chosen again, is not put on the history twice", async () => {
    const before = index();
    const back = backClosesOn(history);
    back.opened(() => undefined);
    history.push(history.location.href);
    await expect.poll(index).toBe(before);
  });

  test("a new address for the page takes the place of the page's, not of the entry", async () => {
    history.push(`${here}?note`);
    const back = backClosesOn(history);
    back.opened(() => undefined);
    history.replace(`${here}?renamed`);
    await expect.poll(at).toBe("renamed");
    history.flush();
    history.back();
    await expect.poll(at).toBe("start");
  });

  test("forward after it closed comes back to the page", async () => {
    const before = index();
    const back = backClosesOn(history);
    const close = vi.fn<() => void>();
    back.opened(close);
    history.flush();
    history.back();
    await expect.poll(() => close.mock.calls.length).toBe(1);
    history.forward();
    // The browser goes forward, and back again, a moment later.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(index()).toBe(before);
    expect(close).toHaveBeenCalledOnce();
  });

  test("the router hears of the pages, not of what is open over them", async () => {
    const back = backClosesOn(history);
    const heard: string[] = [];
    history.subscribe(({ action }) => heard.push(`${action.type} ${at()}`));
    const close = vi.fn<() => void>();
    back.opened(close);
    history.flush();
    history.back();
    await expect.poll(() => close.mock.calls.length).toBe(1);
    back.opened(() => undefined);
    expect(heard).toEqual([]);
    history.push(`${here}?other`);
    await expect.poll(at).toBe("other");
    history.flush();
    history.back();
    await expect.poll(at).toBe("start");
    expect(heard).toEqual(["PUSH other", "BACK start"]);
  });

  test("loaded again with it open, the page is back on its own entry", async () => {
    const before = index();
    backClosesOn(history).opened(() => undefined);
    history.flush();
    expect(index()).toBe(before + 1);
    // What a new page finds: the history as it was, and nothing open.
    backClosesOn(history);
    await expect.poll(index).toBe(before);
  });
});
