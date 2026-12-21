import { afterEach, describe, expect, test } from "vitest";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createSampleVault } from "@kushi/core/core/vault/sample-vault.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { renderApp, unmountApps } from "./testing.tsx";

afterEach(() => {
  unmountApps();
  localStorage.clear();
});

const sampleReady = (vault = createSampleVault()) =>
  fakeVaultSource({ start: { _tag: "Ready", vault } });

/** The editor on screen. */
const editorOnScreen = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

/** The text of the editor `kushiDevEditor` is, if there is one. */
const devEditorText = () => globalThis.kushiDevEditor?.text();

describe("kushiDevEditor, the open note's editor for agents in dev", () => {
  test("is the editor of the note opened", async () => {
    await renderApp("/n/日記/2026-12-10.md", sampleReady());
    await expect.poll(devEditorText).toBe("# 2026-12-10\n\n今天把側欄做出來了。\n");
    expect(globalThis.kushiDevEditor?.element).toBe(editorOnScreen());
  });

  test("reads the editor's snapshot and checks it against the model", async () => {
    await renderApp("/n/日記/2026-12-10.md", sampleReady());
    await expect.poll(devEditorText).toBeDefined();
    const editor = globalThis.kushiDevEditor ?? panic("no kushiDevEditor");
    // Not focused, as an agent finds it before clicking: nothing shows its source yet.
    await editor.settled();
    expect(editor.snapshot().lines.map((line) => line.text)).toEqual([
      "# 2026-12-10",
      "",
      "今天把側欄做出來了。",
      "",
    ]);
    expect(editor.check()).toEqual([]);
  });

  test("follows to the next note opened", async () => {
    const { router } = await renderApp("/n/日記/2026-12-10.md", sampleReady());
    await expect.poll(devEditorText).toBe("# 2026-12-10\n\n今天把側欄做出來了。\n");
    await router.navigate({ to: "/n/$", params: { _splat: "日記/2026-12-9.md" } });
    await expect.poll(devEditorText).toBe("# 2026-12-9\n\n週二，下雨。\n");
    expect(globalThis.kushiDevEditor?.element).toBe(editorOnScreen());
  });

  test("is removed on leaving the note for the main area's hint", async () => {
    const { router } = await renderApp("/n/日記/2026-12-10.md", sampleReady());
    await expect.poll(devEditorText).toBeDefined();
    await router.navigate({ to: "/" });
    await expect.poll(() => "kushiDevEditor" in globalThis).toBe(false);
  });

  test("follows the editor that shows a version changed outside Kushi", async () => {
    const vault = createSampleVault();
    await renderApp("/n/日記/2026-12-10.md", sampleReady(vault));
    await expect.poll(devEditorText).toBeDefined();
    vault.writeOutside("日記/2026-12-10.md", "# 改過了\n");
    window.dispatchEvent(new FocusEvent("focus"));
    await expect.poll(devEditorText).toBe("# 改過了\n");
    expect(globalThis.kushiDevEditor?.element).toBe(editorOnScreen());
  });
});
