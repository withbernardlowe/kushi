import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type FakeKushiServer, fakeKushiServer } from "../adapters/fake-kushi-server.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { type SettingStore, withKushiServer } from "../adapters/kushi-server-source.ts";
import { inChromium } from "../editor/view/testing.ts";
import {
  canBeTapped,
  emulateTouchScreen,
  loggingFetch,
  renderApp,
  showOnComputer,
  showOnPhone,
  signInProgress,
  textsOf,
  unmountApps,
} from "./testing.tsx";

/** The IndexedDB caches the tests made, removed after each test. */
const caches: string[] = [];

beforeEach(() => showOnPhone());
afterEach(async () => {
  unmountApps();
  await Promise.all(
    caches.splice(0).map(
      (name) =>
        new Promise((resolve) => {
          indexedDB.deleteDatabase(name).onsuccess = resolve;
        }),
    ),
  );
});

/** Settings kept in memory, as localStorage would keep them across visits. */
const memorySettings = (): SettingStore => {
  const stored = new Map<string, string>();
  return {
    read: (key) => stored.get(key),
    write: (key, value) => {
      if (value === undefined) stored.delete(key);
      else stored.set(key, value);
    },
  };
};

/**
 * One device, whose browser can open folders or not, as whether it has
 * `showDirectoryPicker` says: `open` is one visit to the app on it.
 */
const device = (server: FakeKushiServer, canOpenFolders: boolean) => {
  const settings = memorySettings();
  const cache = `kushi-cache-test-${crypto.randomUUID()}`;
  caches.push(cache);
  const redirects: string[] = [];
  const requests: string[] = [];
  const open = (callback?: string) =>
    renderApp(
      "/",
      withKushiServer(fakeVaultSource({ canOpenFolders }), {
        appOrigin: "https://app.kushi.test",
        fetch: loggingFetch(server.fetch, requests),
        openVault: server.openVault,
        settings,
        cache,
        redirect: (url) => redirects.push(url),
        callback,
        ...(canOpenFolders
          ? {
              picker: {
                showDirectoryPicker: () => Promise.reject(new DOMException("", "AbortError")),
              },
            }
          : {}),
      }),
    );
  return { open, redirects, requests };
};

const button = (name: string) => page.getByRole("button", { name, exact: true });
const buttonsShown = () => textsOf(".vault-list-actions .button");
const listShown = () => document.querySelector(".vault-list");

/** Goes from the list to signed in, as a person would; `look` is called at each screen on the way. */
const signIn = async (
  server: FakeKushiServer,
  { open, redirects, requests }: ReturnType<typeof device>,
  look: () => void = () => undefined,
) => {
  await open();
  await expect.element(button("連到 Kushi 伺服器")).toBeVisible();
  look();
  await userEvent.click(button("連到 Kushi 伺服器"));
  await userEvent.fill(page.getByRole("textbox", { name: "伺服器網址" }), server.origin);
  look();
  // Enter, not a click on 登入, as server-mode.test.tsx says (#174).
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => signInProgress(redirects, requests))
    .toEqual(expect.objectContaining({ redirects: 1 }));
  const callback = server.approve(redirects[0] ?? "");
  unmountApps();
  return open(callback);
};

const twoVaults = () =>
  fakeKushiServer({
    vaults: { 工作: { files: { "會議.md": "" } }, 日常: { files: { "散步.md": "" } } },
  });

describe("a browser that cannot open folders", () => {
  test("is offered the Kushi server first, and nothing about folders on a computer", async () => {
    await device(twoVaults(), false).open();
    await expect.element(button("連到 Kushi 伺服器")).toBeVisible();
    expect(buttonsShown()).toEqual(["連到 Kushi 伺服器"]);
    expect(listShown()?.textContent).not.toMatch(/目錄|Chrome/);
    // Nothing kept empty for what is not there: what the screen says, then the button.
    expect(listShown()?.childElementCount).toBe(2);
  });

  test("has no 同步到電腦上的目錄 in 離線存取…", async () => {
    const server = twoVaults();
    await signIn(server, device(server, false));
    await userEvent.click(button("更多").first());
    await userEvent.click(page.getByRole("menuitem", { name: "離線存取…" }));
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(textsOf(".offline-access-label")).toEqual([
      "只存看過的筆記",
      "在這個瀏覽器存下全部筆記",
    ]);
  });
});

describe("a browser that can, in a window as narrow", () => {
  test("is offered what it is on a wide one", async () => {
    await device(twoVaults(), true).open();
    await expect.element(button("開啟電腦上的目錄")).toBeVisible();
    expect(buttonsShown()).toEqual(["開啟電腦上的目錄", "連到 Kushi 伺服器"]);
    await expect.element(page.getByText("選一個裝 Markdown 檔案的目錄當作筆記庫。")).toBeVisible();
  });
});

describe("⋯ on a vault, in the phone layout", () => {
  test("opens a sheet under the vault's name; 離線存取… there opens its dialog", async () => {
    const server = twoVaults();
    await signIn(server, device(server, false));
    await userEvent.click(button("更多").last());
    const sheet = page.getByRole("dialog", { name: "更多" });
    await expect.element(sheet.getByText("日常", { exact: true })).toBeVisible();
    expect(sheet.element().getBoundingClientRect().bottom).toBe(844);
    await userEvent.click(sheet.getByRole("menuitem", { name: "離線存取…" }));
    await expect
      .element(page.getByRole("dialog", { name: "在這台裝置上，「日常」要存多少？" }))
      .toBeVisible();
    expect(sheet.query()).toBeNull();
  });
});

test("離線存取… set in the list holds in the vault open before, once back is in it", async () => {
  const server = twoVaults();
  const { router } = await signIn(server, device(server, false));
  await userEvent.click(button("日常"));
  const expectSetTo = async (label: RegExp) => {
    await userEvent.click(page.getByRole("menuitem", { name: "離線存取…" }));
    await expect.element(page.getByRole("radio", { name: label })).toBeChecked();
  };
  await userEvent.click(button("日常"));
  await userEvent.click(page.getByRole("menuitem", { name: "切換筆記庫…" }));
  await userEvent.click(button("更多").last());
  await expectSetTo(/^只存看過的筆記/);
  await userEvent.click(page.getByRole("radio", { name: /^在這個瀏覽器存下全部筆記/ }));
  await userEvent.click(button("套用"));
  await expect.element(page.getByText("瀏覽器裡存全部筆記")).toBeVisible();
  router.history.back();
  await expect.element(page.getByRole("link", { name: /^散步 / })).toBeVisible();
  await userEvent.click(button("日常"));
  await expectSetTo(/^在這個瀏覽器存下全部筆記/);
});

test.runIf(inChromium)("⋯ on a vault shows without a hover on a tablet", async () => {
  await showOnComputer();
  const server = twoVaults();
  await signIn(server, device(server, false));
  const more = button("更多").last();
  await expect.element(more).toBeInTheDocument();
  expect(getComputedStyle(more.element()).opacity).toBe("0");
  await emulateTouchScreen();
  expect(getComputedStyle(more.element()).opacity).toBe("1");
});

test.runIf(inChromium).for([390, 320])(
  "connecting to a Kushi server and signing in fits a window %ipx wide",
  async (width) => {
    await showOnPhone(width, 640);
    await emulateTouchScreen();
    const long = "名稱很長的筆記庫".repeat(6);
    const server = fakeKushiServer({ vaults: { 工作: { files: {} }, [long]: { files: {} } } });
    const seen: string[] = [];
    /** Nothing is cut off or goes past the sides, and what is tapped is large enough. */
    const look = () => {
      seen.push(document.querySelector(".vault-list")?.textContent ?? "");
      expect(document.documentElement.scrollWidth).toBe(width);
      for (const each of document.querySelectorAll(
        ".vault-list button, .vault-list input, .vault-list p, .vault-list-access",
      )) {
        const { left, right } = each.getBoundingClientRect();
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(width);
        if (!each.matches("button, input")) continue;
        expect(each.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
        expect(canBeTapped(each)).toBe(true);
      }
    };
    await signIn(server, device(server, false), look);
    await expect.element(button(long)).toBeVisible();
    look();
    // The name keeps the row's width; how this device keeps the vault is under it.
    const row = button(long).element();
    const name = row.querySelector(".vault-list-name")?.getBoundingClientRect();
    const access = row.querySelector(".vault-list-access")?.getBoundingClientRect();
    expect(access?.top).toBeGreaterThanOrEqual(name?.bottom ?? Infinity);
    await userEvent.click(button("在伺服器建立筆記庫…"));
    await expect.element(page.getByRole("textbox", { name: "筆記庫名稱" })).toHaveFocus();
    look();
    expect(seen.length).toBe(4);
  },
);
