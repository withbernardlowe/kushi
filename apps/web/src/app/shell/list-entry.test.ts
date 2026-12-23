import { createMemoryHistory, type RouterHistory } from "@tanstack/react-router";
import { afterEach, describe, expect, test } from "vitest";
import { backClosesOn } from "./back-closes.ts";
import { type ListEntry, listEntryOn } from "./list-entry.ts";

/** A history that goes back at once, and one that does it later, as the browser's does. */
const kinds = {
  "at once": (at: string) => createMemoryHistory({ initialEntries: [at] }),
  later: (at: string) => {
    const history = createMemoryHistory({ initialEntries: [at] });
    const { go } = history;
    history.go = (count) => void setTimeout(() => go(count));
    return history;
  },
};

describe.each(Object.entries(kinds))(
  "the way back to the list, on a history that goes back %s",
  (_kind, make) => {
    let history: RouterHistory;
    let list: ListEntry;
    const start = (at: string) => {
      history = make(at);
      const backCloses = backClosesOn(history);
      list = listEntryOn(history);
      return backCloses;
    };
    afterEach(() => history.destroy());

    const at = () => history.location.pathname;
    // oxlint-disable-next-line eslint/no-underscore-dangle -- the name is the router's.
    const index = () => history.location.state.__TSR_index;

    test("goes back over every note opened since, pressed twice or not", async () => {
      start("/n/before");
      history.push("/");
      history.push("/n/a");
      history.push("/n/b");
      history.replace("/n/renamed");
      list.goToList();
      list.goToList();
      await expect.poll(at).toBe("/");
      expect(index()).toBe(1);
    });

    test("takes the page's place when no list came before it", async () => {
      start("/n/a");
      history.push("/n/b");
      list.goToList();
      await expect.poll(at).toBe("/");
      expect(index()).toBe(1);
      history.push("/n/c");
      list.goToList();
      await expect.poll(at).toBe("/");
      expect(index()).toBe(1);
    });

    test("finds the list from a note opened out of a sheet", async () => {
      const backCloses = start("/");
      history.push("/n/a");
      backCloses.opened(() => undefined);
      history.push("/n/b");
      await expect.poll(at).toBe("/n/b");
      expect(index()).toBe(2);
      list.goToList();
      await expect.poll(at).toBe("/");
      expect(index()).toBe(0);
    });

    test("the page it is on, opened again, makes no new entry", async () => {
      start("/");
      history.push("/n/a");
      history.push("/n/a");
      expect(index()).toBe(1);
    });

    test("goes up to the page this one was opened from, pressed twice or not", async () => {
      start("/");
      history.push("/f/a");
      history.push("/f/a/b");
      history.push("/f/a/b/c");
      list.goUpTo("/f/a/b");
      list.goUpTo("/f/a/b");
      await expect.poll(at).toBe("/f/a/b");
      expect(index()).toBe(2);
      list.goUpTo("/f/a");
      await expect.poll(at).toBe("/f/a");
      expect(index()).toBe(1);
    });

    test("goes up in place of this one when it was opened from elsewhere", async () => {
      start("/");
      history.push("/f/a/b");
      list.goUpTo("/f/a");
      await expect.poll(at).toBe("/f/a");
      expect(index()).toBe(1);
      list.goUpTo("/f");
      expect(at()).toBe("/f");
      expect(index()).toBe(1);
      list.goToList();
      await expect.poll(at).toBe("/");
      expect(index()).toBe(0);
    });

    test("goes up to a page whose address is written another way", async () => {
      start("/f/甲");
      history.push("/f/%E7%94%B2/b");
      list.goUpTo("/f/%E7%94%B2");
      await expect.poll(index).toBe(0);
    });
  },
);
