import { afterEach, describe, expect, test } from "vitest";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault, type MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { COFFEE_BEANS_JPG, COFFEE_CUP_PNG } from "@kushi/core/core/vault/sample-images.ts";
import { renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const ready = (vault: MemoryVault) => fakeVaultSource({ start: { _tag: "Ready", vault } });

/** The natural sizes of the images the editor shows, in order. */
const shownImages = () =>
  Array.from(
    document.querySelectorAll<HTMLImageElement>(".kushi-figure img"),
    (image) => `${image.naturalWidth}x${image.naturalHeight}`,
  );

/** What the boxes of embeds that show no image say. */
const failures = () =>
  Array.from(document.querySelectorAll(".kushi-figure-failed"), (box) => box.textContent);

describe("image embeds in the app", () => {
  test("a note shows the vault's image an embed points to", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: {
        "日記/咖啡.md": "今天的豆子：\n![[咖啡豆.jpg]]\n",
        "附件/咖啡豆.jpg": COFFEE_BEANS_JPG,
      },
    });
    await renderApp("/n/日記/咖啡.md", ready(vault));
    await expect.poll(shownImages).toEqual(["240x160"]);
  });

  test("an image added outside Kushi shows once the person comes back", async () => {
    const vault = createMemoryVault({
      name: "筆記庫",
      files: { "杯子.md": "![[咖啡杯.png]]" },
    });
    await renderApp("/n/杯子.md", ready(vault));
    await expect.poll(failures).toEqual(["找不到 咖啡杯.png"]);
    vault.writeOutside("附件/咖啡杯.png", COFFEE_CUP_PNG);
    window.dispatchEvent(new FocusEvent("focus"));
    await expect.poll(shownImages).toEqual(["160x120"]);
    expect(failures()).toEqual([]);
  });
});
