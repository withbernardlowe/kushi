import { describe, expect, test } from "vitest";
import { err, ok, type AsyncResult } from "@kushi/core/lib/result/index.ts";
import { fakeServiceWorker } from "./fake-service-worker.ts";
import { createUpdater, LatestVersionUnreachable } from "./updater.ts";

const setup = (
  fetchLatestCommit: () => AsyncResult<string, LatestVersionUnreachable> = async () =>
    ok("def5678"),
) => {
  const serviceWorker = fakeServiceWorker();
  const updater = createUpdater({
    serviceWorker: serviceWorker.port,
    fetchLatestCommit,
  });
  return { serviceWorker, updater };
};

describe("createUpdater", () => {
  test("a new version found while the app loads takes over without asking", () => {
    const { serviceWorker, updater } = setup();
    serviceWorker.newVersionWaiting();
    expect(serviceWorker.activations()).toBe(1);
    expect(updater.getState().updateReady).toBe(false);
  });

  test("a new version found while the app is in use waits for the viewer to tap 更新", async () => {
    const { serviceWorker, updater } = setup();
    let notified = 0;
    updater.subscribe(() => {
      notified += 1;
    });
    await updater.check();
    serviceWorker.newVersionWaiting();
    expect(serviceWorker.activations()).toBe(0);
    expect(updater.getState().updateReady).toBe(true);
    expect(notified).toBeGreaterThan(0);

    updater.apply();
    expect(serviceWorker.activations()).toBe(1);
  });

  test("knows the deployed version only after a check", async () => {
    const { serviceWorker, updater } = setup();
    expect(updater.getState().latest).toEqual({ _tag: "NotChecked" });
    const checking = updater.check();
    expect(updater.getState().latest).toEqual({ _tag: "Checking" });
    await checking;
    expect(updater.getState().latest).toEqual({ _tag: "Known", commit: "def5678" });
    expect(serviceWorker.updateChecks()).toBe(1);
  });

  test("says the deployed version is unreachable when version.json cannot be fetched", async () => {
    const { updater } = setup(async () => err(new LatestVersionUnreachable("offline")));
    await updater.check();
    expect(updater.getState().latest).toEqual({ _tag: "Unreachable" });
  });
});
