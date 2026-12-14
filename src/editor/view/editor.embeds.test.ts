import { afterEach, describe, expect, test } from "vitest";
import { vaultFilesOf } from "../../core/links/index.ts";
import { treeOf } from "../../core/links/testing.ts";
import {
  FileNotFound,
  type NotePath,
  parseNotePath,
  type ReadBytesError,
  VaultAccessFailed,
} from "../../core/vault/index.ts";
import { type AsyncResult, err, match, ok, panic } from "../../lib/result/index.ts";
import type { EditorView, LinkFiles } from "./index.ts";
import { lineAt, measureLayout, mountForTest, placeCaret, unmountAll } from "./testing.ts";

afterEach(unmountAll);

const INK_FAINT = "rgb(179, 176, 170)";

const pathOf = (raw: string): NotePath =>
  match(parseNotePath(raw), { Ok: ({ value }) => value, Err: () => panic(`bad path ${raw}`) });

/** A PNG `width` by `height`, filled with one colour. */
const png = async (width: number, height: number): Promise<Uint8Array<ArrayBuffer>> => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d") ?? panic("no 2d context");
  context.fillStyle = "#8a6a4a";
  context.fillRect(0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
};

/** What a file of the test vault reads as: its bytes, or a failure. */
type FakeFile = Uint8Array<ArrayBuffer> | "unreadable";

/**
 * A vault of `files` as the editor sees it: listed for the resolver, and
 * read through `readImage`, which counts its reads.
 */
const fakeVault = (files: Readonly<Record<string, FakeFile>>) => {
  let current = vaultFilesOf(treeOf(Object.keys(files)));
  const contents = new Map(Object.entries(files));
  const listeners = new Set<() => void>();
  const reads: string[] = [];
  const linkFiles: LinkFiles = {
    current: () => current,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const readImage = async (
    path: NotePath,
  ): AsyncResult<Uint8Array<ArrayBuffer>, ReadBytesError> => {
    reads.push(path);
    const content = contents.get(path);
    if (content === undefined) return err(new FileNotFound(path));
    if (content === "unreadable") return err(new VaultAccessFailed("unreadable"));
    return ok(content);
  };
  return {
    linkFiles,
    readImage,
    reads,
    /** Adds a file, as if written outside Kushi, and lists the vault again. */
    add: (path: string, content: FakeFile) => {
      contents.set(path, content);
      current = vaultFilesOf(treeOf([...contents.keys()]));
      for (const listener of listeners) listener();
    },
  };
};

type FakeVault = ReturnType<typeof fakeVault>;

const NOTE_PATH = pathOf("筆記/旅行.md");

const mount = (text: string, vault: FakeVault): EditorView =>
  mountForTest(text, {
    linkFiles: vault.linkFiles,
    notePath: NOTE_PATH,
    readImage: vault.readImage,
  });

/** The images drawn below line `line`, once decoded. */
const imagesBelow = (view: EditorView, line: number): HTMLImageElement[] => {
  const figures = lineAt(view, line).nextElementSibling;
  return figures?.classList.contains("kushi-figures") === true
    ? Array.from(figures.querySelectorAll("img"))
    : [];
};

/** The natural sizes of the images below line `line`. */
const sizesBelow = (view: EditorView, line: number): string[] =>
  imagesBelow(view, line).map((image) => `${image.naturalWidth}x${image.naturalHeight}`);

describe("image embeds", () => {
  test("![[a.png]] shows the vault's image below its line", async () => {
    const vault = fakeVault({ "附件/a.png": await png(40, 30), "b.png": await png(20, 10) });
    const view = mount("![[a.png]]\n文字", vault);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
    expect(lineAt(view, 0).textContent).toBe("![[a.png]]");
    expect(view.text()).toBe("![[a.png]]\n文字");
  });

  test("![[a note]] and ![[x.pdf]] stay plain text, with nothing below them", async () => {
    const vault = fakeVault({ "某筆記.md": "unreadable", "x.pdf": "unreadable" });
    const view = mount("![[某筆記]]\n![[x.pdf]]", vault);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lineAt(view, 0).nextElementSibling).toBe(lineAt(view, 1));
    expect(vault.reads).toEqual([]);
  });
});

describe("the source of a line of embeds only", () => {
  test("hides while the caret is elsewhere and shows with the caret anywhere on the line, moving nothing", async () => {
    const vault = fakeVault({ "a.png": await png(40, 30), "b.png": await png(30, 20) });
    const view = mount("第一行\n![[a.png]] ![[b.png]]\n第三行", vault);
    await placeCaret(view, 0, 0);
    await expect.poll(() => sizesBelow(view, 1)).toEqual(["40x30", "30x20"]);
    await document.fonts.ready;
    expect(getComputedStyle(lineAt(view, 1)).visibility).toBe("hidden");
    const before = measureLayout(view.element);
    const imagesBefore = imagesBelow(view, 1).map((image) => image.getBoundingClientRect().top);
    for (const column of [0, 5, 10, 21]) {
      await placeCaret(view, 1, column);
      expect(getComputedStyle(lineAt(view, 1)).visibility, `at ${column}`).toBe("visible");
      expect(measureLayout(view.element), `at ${column}`).toEqual(before);
      expect(imagesBelow(view, 1).map((image) => image.getBoundingClientRect().top)).toEqual(
        imagesBefore,
      );
    }
    await placeCaret(view, 2, 1);
    expect(getComputedStyle(lineAt(view, 1)).visibility).toBe("hidden");
    expect(measureLayout(view.element)).toEqual(before);
  });

  test("an embed among text is always shown, faint, its image below the whole line", async () => {
    const vault = fakeVault({ "a.png": await png(40, 30) });
    const view = mount("看這張 ![[a.png]] 很美\n下一行", vault);
    await placeCaret(view, 1, 0);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
    const line = lineAt(view, 0);
    expect(getComputedStyle(line).visibility).toBe("visible");
    const source = line.querySelector(".kushi-mark") ?? panic("no faint source");
    expect(source.textContent).toBe("![[a.png]]");
    expect(getComputedStyle(source).color).toBe(INK_FAINT);
    const image = imagesBelow(view, 0)[0] ?? panic("no image");
    expect(image.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      line.getBoundingClientRect().bottom,
    );
  });
});
