import { afterEach, describe, expect, test, vi } from "vitest";
import { resetApp } from "./reset.ts";

describe("resetApp", () => {
  afterEach(() => {
    localStorage.removeItem("kushi-reset-test");
  });

  test("clears the cached app and reloads, keeping the viewer's own data", async () => {
    await (await caches.open("workbox-precache-v2")).put("/index.html", new Response("old"));
    await (await caches.open("fonts")).put("/font.woff2", new Response("font"));
    localStorage.setItem("kushi-reset-test", "kept");
    const reload = vi.fn<() => void>();

    const result = await resetApp(reload);

    expect(result._tag).toBe("Ok");
    expect(await caches.keys()).toEqual([]);
    expect(localStorage.getItem("kushi-reset-test")).toBe("kept");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
