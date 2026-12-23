import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import {
  createSampleVault,
  SAMPLE_NOTE,
  SAMPLE_NOTE_PATH,
} from "@kushi/core/core/vault/sample-vault.ts";
import { drawnFonts, fontFamilies, inChromium } from "../editor/view/testing.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { renderApp, showFileTreeIn } from "./testing.tsx";

/** The sample vault, already open. */
const sampleVault = () => fakeVaultSource({ start: { _tag: "Ready", vault: createSampleVault() } });

/** Renders the app at `path` with the sample vault open. */
const renderAt = async (path: string): Promise<HTMLElement> =>
  (await renderApp(path, sampleVault())).container;

/** The sample note, opened from the sample vault. */
const SAMPLE = `/n/${SAMPLE_NOTE_PATH}`;

// These tests work in the file tree, which the sidebar shows once chosen.
beforeEach(() => showFileTreeIn("我的筆記", "標點", "混排"));

afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset["theme"];
  localStorage.clear();
});

/** The editor, once the note has been read from the vault. */
const editorIn = async (container: HTMLElement): Promise<HTMLElement> => {
  await expect.poll(() => container.querySelector(".kushi-editor-text")).not.toBeNull();
  return (
    container.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on the page")
  );
};

describe("a note page", () => {
  test("is an editor holding the note from the vault", async () => {
    const editor = await editorIn(await renderAt(SAMPLE));
    const lines = Array.from(editor.querySelectorAll(".kushi-line"), (line) => line.textContent);
    expect(lines.join("\n")).toBe(SAMPLE_NOTE);
  });

  test("lays the text column out with the default note typography", async () => {
    await page.viewport(1280, 800);
    const editor = await editorIn(await renderAt(SAMPLE));
    const style = getComputedStyle(editor);
    expect(style.fontSize).toBe("16px");
    expect(Number.parseFloat(style.lineHeight)).toBe(27);
    expect(fontFamilies(style).slice(0, 5)).toEqual([
      "Kushi CJK Punct Sans",
      "Inter Variable",
      "Noto Sans TC Variable",
      "Noto Sans SC Variable",
      "Noto Sans JP Variable",
    ]);
    // At every pixel ratio, the 1x the tests run at included.
    expect(style.fontWeight).toBe("350");
    expect(style.getPropertyValue("text-autospace")).toBe("normal");
    // Firefox has no text-spacing-trim yet, so there it reads as unset.
    const trimSupported = inChromium || CSS.supports("text-spacing-trim: normal");
    expect(style.getPropertyValue("text-spacing-trim")).toBe(trimSupported ? "normal" : "");
    // measure: 46 characters of 16px.
    expect(editor.getBoundingClientRect().width).toBeCloseTo(46 * 16, 0);
    // From a whole pixel, so every row starts on one: bullets are drawn alike.
    const { top } = editor.getBoundingClientRect();
    expect(Math.abs(top - Math.round(top))).toBeLessThan(0.02);
  });

  test.each([
    ["a computer", 1280, 800],
    ["a phone", 390, 844],
  ])("on %s, sets headings and paragraph gaps in the note typography", async (_, width, height) => {
    await page.viewport(width, height);
    const editor = await editorIn(await renderAt(SAMPLE));
    const lineWith = (text: string) =>
      Array.from(editor.querySelectorAll<HTMLElement>(".kushi-line")).find(
        (line) => line.textContent === text,
      ) ?? panic(`no line ${text}`);
    const h1 = getComputedStyle(lineWith("# 在咖啡店寫字的一年"));
    expect(h1.fontSize).toBe("25.6px");
    expect(Number.parseFloat(h1.lineHeight)).toBe(33);
    const h2 = getComputedStyle(lineWith("## 工具"));
    expect(h2.fontSize).toBe("20.8px");
    expect(Number.parseFloat(h2.lineHeight)).toBe(27);
    const h3 = getComputedStyle(lineWith("### 筆電與編輯器"));
    expect(h3.fontSize).toBe("16px");
    expect(h3.fontWeight).toBe("700");
    // Above and below each level.
    const room = ({ paddingTop, paddingBottom }: CSSStyleDeclaration) => [
      paddingTop,
      paddingBottom,
    ];
    expect([h1, h2, h3].map(room)).toEqual([
      ["28px", "4px"],
      ["20px", "4px"],
      ["12px", "4px"],
    ]);
    // paragraph-gap: one character of the 16px body.
    expect(lineWith("").getBoundingClientRect().height).toBeCloseTo(16, 0);
  });

  test.each([
    ["light", "rgb(54, 52, 49)", "rgb(237, 235, 231)"],
    ["dark", "rgb(209, 209, 209)", "rgb(38, 38, 38)"],
  ])("uses the %s ink and paper colours", async (theme, ink, paper) => {
    document.documentElement.dataset["theme"] = theme;
    const editor = await editorIn(await renderAt(SAMPLE));
    expect(getComputedStyle(editor).color).toBe(ink);
    expect(getComputedStyle(document.body).backgroundColor).toBe(paper);
  });

  test.runIf(inChromium)(
    "draws traditional Chinese, simplified Chinese and Japanese with the bundled fonts, none with a system font",
    async () => {
      // Noto Sans TC has no 简这们 or 気続; the faces after it in font-sans
      // must fill them in.
      const paragraphs = [
        "繁體中文：寫字的時候要清楚，說話也是。",
        "简体中文：这是我们说的汤，没写对时为什么。",
        "日本語：気持ちを続けて書いています。",
      ];
      const vault = createMemoryVault({
        name: "混排",
        files: { "混排.md": paragraphs.join("\n\n") },
      });
      await editorIn(
        (await renderApp("/n/混排.md", fakeVaultSource({ start: { _tag: "Ready", vault } })))
          .container,
      );
      await document.fonts.ready;
      const drawnWith = new Set<string>();
      for (const paragraph of paragraphs) {
        for (const name of await drawnFonts(paragraph)) drawnWith.add(name);
      }
      // CDP names faces, not CSS families: compare prefixes.
      const bundled = /^(Inter|Noto Sans (TC|SC|JP))\b/;
      expect([...drawnWith].filter((name) => !bundled.test(name))).toEqual([]);
      expect([...drawnWith].some((name) => name.startsWith("Noto Sans SC"))).toBe(true);
    },
  );

  describe.runIf(inChromium)("the punctuation Chinese shares with English (— ‘ ’ “ ” …)", () => {
    // CDP names faces, not CSS families: compare prefixes.
    const faces = (names: string[]) =>
      names.map((name) => /^(Inter|Noto Sans TC)\b/.exec(name)?.[0] ?? name).toSorted();

    const openNote = async (name: string, text: string) => {
      await page.viewport(1280, 800);
      const vault = createMemoryVault({ name: "標點", files: { [`${name}.md`]: text } });
      await editorIn(
        (
          await renderApp(
            `/n/${encodeURIComponent(name)}.md`,
            fakeVaultSource({ start: { _tag: "Ready", vault } }),
          )
        ).container,
      );
      await document.fonts.ready;
    };

    test("is drawn with Noto Sans TC in the note, the English around it with Inter", async () => {
      await openNote("筆記", "Kushi……“draft”");
      // Without the Chinese face first, Inter draws all of it.
      expect(faces(await drawnFonts("Kushi……“draft”"))).toEqual(["Inter", "Noto Sans TC"]);
    });

    test("is drawn with Noto Sans TC in the file tree and the breadcrumb too", async () => {
      await openNote("Plan——“draft”", "正文");
      for (const at of [
        '//*[@aria-label="目錄樹"]//text()[contains(., "draft")]',
        '//*[@class="breadcrumb"]//text()[contains(., "draft")]',
      ]) {
        expect({ at, faces: faces(await drawnFonts(at)) }).toEqual({
          at,
          faces: ["Inter", "Noto Sans TC"],
        });
      }
    });
  });

  test("shows the short commit hash it was built from, as the button to the version panel", async () => {
    await renderAt("/");
    await expect.element(page.getByRole("button", { name: /^[0-9a-f]{7}$/ })).toBeVisible();
  });
});

describe("the theme toggle", () => {
  const LIGHT_PAPER = "rgb(237, 235, 231)";
  const DARK_PAPER = "rgb(38, 38, 38)";

  // Headless Chromium reports a light system theme; these tests start from it.
  const expectSystemLight = () =>
    expect(matchMedia("(prefers-color-scheme: dark)").matches).toBe(false);

  const toggleIn = (container: HTMLElement): HTMLButtonElement =>
    container.querySelector<HTMLButtonElement>('button[aria-label="深色"]') ??
    panic("no theme toggle on the page");

  test("follows the system theme until clicked, then switches to the other one", async () => {
    expectSystemLight();
    const toggle = toggleIn(await renderAt("/"));
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(getComputedStyle(document.body).backgroundColor).toBe(LIGHT_PAPER);

    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(getComputedStyle(document.body).backgroundColor).toBe(DARK_PAPER);
    expect(localStorage.getItem("kushi-theme")).toBe("dark");
  });

  test("switching back to the system's theme follows the system again", async () => {
    expectSystemLight();
    const toggle = toggleIn(await renderAt("/"));
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(getComputedStyle(document.body).backgroundColor).toBe(LIGHT_PAPER);
    expect(document.documentElement.dataset["theme"]).toBeUndefined();
    expect(localStorage.getItem("kushi-theme")).toBeNull();
  });

  test("shows the theme already chosen before the page loaded as pressed", async () => {
    // What index.html's inline script does with a stored choice, before first paint.
    document.documentElement.dataset["theme"] = "dark";
    const toggle = toggleIn(await renderAt("/"));
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(toggle);
    expect(getComputedStyle(document.body).backgroundColor).toBe(LIGHT_PAPER);
  });

  test("still switches when storage is unavailable", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      // oxlint-disable-next-line kushi/no-throw -- simulates blocked site data
      throw new DOMException("blocked", "SecurityError");
    });
    try {
      const toggle = toggleIn(await renderAt("/"));
      await userEvent.click(toggle);
      expect(getComputedStyle(document.body).backgroundColor).toBe(DARK_PAPER);
    } finally {
      setItem.mockRestore();
    }
  });

  test("works from the keyboard", async () => {
    const toggle = toggleIn(await renderAt("/"));
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await userEvent.keyboard(" ");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  test("leaves the caret in the editor, so typing carries on where it was", async () => {
    const container = await renderAt(SAMPLE);
    const editor = await editorIn(container);
    await userEvent.click(editor.firstElementChild ?? panic("the editor has no lines"));
    await userEvent.keyboard("{Home}ab");
    await userEvent.click(toggleIn(container));
    await userEvent.keyboard("cd");
    expect(editor.firstElementChild?.textContent).toContain("abcd");
  });
});

test("shows a not-found page, not a blank one, for an unknown address", async () => {
  const container = await renderAt("/no/such/page");
  expect(container.querySelector("main h1")?.textContent).toBe("找不到這個頁面");
  expect(container.querySelector('main a[href="/"]')).not.toBeNull();
});
