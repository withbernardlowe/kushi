import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { err, ok, type AsyncResult } from "@kushi/core/lib/result/index.ts";
import { fakeServiceWorker } from "./fake-service-worker.ts";
import { ResetFailed } from "./reset.ts";
import { UpdateBar } from "./update-bar.tsx";
import { createUpdater, LatestVersionUnreachable } from "./updater.ts";
import { UpdaterContext } from "./update-context.ts";
import { VersionPanel } from "./version-panel.tsx";
import { VersionView } from "./version-view.tsx";

const render = async (node: ReactNode): Promise<void> => {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => createRoot(container).render(node));
};

afterEach(() => {
  document.body.replaceChildren();
});

const setup = (
  latest: () => AsyncResult<string, LatestVersionUnreachable> = async () => ok("def5678"),
) => {
  const serviceWorker = fakeServiceWorker();
  const updater = createUpdater({
    serviceWorker: serviceWorker.port,
    fetchLatestCommit: latest,
  });
  return { serviceWorker, updater };
};

describe("UpdateBar", () => {
  test("stays empty while no new version is ready", async () => {
    const { updater } = setup();
    await render(<UpdateBar updater={updater} />);
    await expect.element(page.getByRole("status")).toBeEmptyDOMElement();
  });

  test("asks the viewer to update, with no way to put it off", async () => {
    const { serviceWorker, updater } = setup();
    await render(<UpdateBar updater={updater} />);
    await act(async () => {
      await updater.check();
      serviceWorker.newVersionWaiting();
    });

    await expect.element(page.getByRole("status").getByText("有新版本 def5678")).toBeVisible();
    expect(page.getByRole("button").all()).toHaveLength(1);

    await page.getByRole("button", { name: "更新" }).click();
    expect(serviceWorker.activations()).toBe(1);
  });
});

describe("VersionPanel", () => {
  const openPanel = async (): Promise<void> => {
    await page.getByRole("button", { name: "abc1234" }).click();
  };

  test("checks for a new version when opened and says when the app is up to date", async () => {
    const { serviceWorker, updater } = setup(async () => ok("abc1234"));
    await render(
      <VersionPanel commit="abc1234" updater={updater} reset={async () => ok(undefined)} />,
    );
    await openPanel();

    await expect.element(page.getByText("目前版本 abc1234")).toBeVisible();
    await expect.element(page.getByText("已是最新")).toBeVisible();
    expect(serviceWorker.updateChecks()).toBe(1);
  });

  test("shows a newer deployed version as downloading until it is ready", async () => {
    const { serviceWorker, updater } = setup();
    await render(
      <VersionPanel commit="abc1234" updater={updater} reset={async () => ok(undefined)} />,
    );
    await openPanel();
    await expect.element(page.getByText("最新版 def5678，下載中…")).toBeVisible();

    act(() => serviceWorker.newVersionWaiting());
    await expect.element(page.getByText("最新版 def5678，已下載")).toBeVisible();
  });

  test("says when the deployed version cannot be reached", async () => {
    const { updater } = setup(async () => err(new LatestVersionUnreachable("offline")));
    await render(
      <VersionPanel commit="abc1234" updater={updater} reset={async () => ok(undefined)} />,
    );
    await openPanel();
    await expect.element(page.getByText("無法取得最新版本")).toBeVisible();
  });

  test("checks again on request", async () => {
    const { serviceWorker, updater } = setup();
    await render(
      <VersionPanel commit="abc1234" updater={updater} reset={async () => ok(undefined)} />,
    );
    await openPanel();
    await page.getByRole("button", { name: "檢查更新" }).click();
    await vi.waitFor(() => expect(serviceWorker.updateChecks()).toBe(2));
  });

  test("resets the app only after the viewer confirms", async () => {
    const { updater } = setup();
    const reset = vi.fn<() => AsyncResult<void, ResetFailed>>(async () => ok(undefined));
    await render(<VersionPanel commit="abc1234" updater={updater} reset={reset} />);
    await openPanel();

    await page.getByRole("button", { name: "強制重設" }).click();
    expect(reset).not.toHaveBeenCalled();
    await expect
      .element(page.getByText("清除 Kushi 的快取並重新載入，筆記和設定不受影響。"))
      .toBeVisible();

    await page.getByRole("button", { name: "取消" }).click();
    await expect.element(page.getByRole("button", { name: "強制重設" })).toBeVisible();

    await page.getByRole("button", { name: "強制重設" }).click();
    await page.getByRole("button", { name: "清除並重新載入" }).click();
    expect(reset).toHaveBeenCalledTimes(1);
  });

  test("says what to do when the reset fails", async () => {
    const { updater } = setup();
    await render(
      <VersionPanel
        commit="abc1234"
        updater={updater}
        reset={async () => err(new ResetFailed("denied"))}
      />,
    );
    await openPanel();
    await page.getByRole("button", { name: "強制重設" }).click();
    await page.getByRole("button", { name: "清除並重新載入" }).click();
    await expect
      .element(page.getByText("無法清除快取。請在瀏覽器設定裡刪除這個網站的資料。"))
      .toBeVisible();
  });

  test("has nothing to check without a service worker, as under pnpm dev", async () => {
    await render(
      <VersionPanel commit="abc1234" updater={undefined} reset={async () => ok(undefined)} />,
    );
    await openPanel();
    await expect.element(page.getByText("開發模式沒有 service worker")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "檢查更新" })).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "強制重設" })).toBeDisabled();
  });
});

describe("VersionView", () => {
  test("checks as it opens and on request, and asks before resetting", async () => {
    const { serviceWorker, updater } = setup();
    // The system's back closes it, so it is in a router.
    const router = createRouter({
      history: createMemoryHistory(),
      routeTree: createRootRoute({ component: () => <VersionView onClose={() => {}} /> }),
    });
    await render(
      <UpdaterContext value={updater}>
        <RouterProvider router={router} />
      </UpdaterContext>,
    );
    const dialog = page.getByRole("dialog", { name: "版本" });
    await expect.element(dialog.getByText("最新版 def5678，下載中…")).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "關閉" })).toHaveFocus();
    expect(serviceWorker.updateChecks()).toBe(1);

    await dialog.getByRole("button", { name: "檢查更新" }).click();
    await vi.waitFor(() => expect(serviceWorker.updateChecks()).toBe(2));

    await dialog.getByRole("button", { name: "強制重設" }).click();
    await expect.element(dialog.getByRole("button", { name: "清除並重新載入" })).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect.element(dialog.getByRole("button", { name: "強制重設" })).toBeVisible();
  });
});
