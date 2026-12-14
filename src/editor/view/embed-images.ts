import { resolveLink } from "../../core/links/index.ts";
import {
  nameOf,
  type NotePath,
  type ReadBytesError,
  splitExtension,
} from "../../core/vault/index.ts";
import { type AsyncResult, fromPromise, match } from "../../lib/result/index.ts";
import type { Embed, ImageSize } from "../core/index.ts";
import type { LinkFiles } from "./link-suggestions.ts";
import { embedOfFigure, FIGURE_CLASS } from "./render.ts";

/** Reads the bytes of a file of the vault, by its Note Path. */
export type ReadImage = (path: NotePath) => AsyncResult<Uint8Array<ArrayBuffer>, ReadBytesError>;

/** What the editor needs to draw the images a note embeds. */
export type ImageSource = {
  /** The note being edited, which relative destinations start from. */
  readonly notePath: NotePath;
  /** The vault's files, which destinations are resolved against. */
  readonly files: LinkFiles;
  readonly read: ReadImage;
};

/** The box that stands in for an image the embed cannot show; its text says why. */
export const FIGURE_FAILED_CLASS = "kushi-figure-failed";

/** The browser could not decode the bytes as an image. */
class ImageDecodeFailed {
  readonly _tag = "ImageDecodeFailed";
  constructor(readonly cause: unknown) {}
}

/** The natural size of an image, in CSS pixels. */
type Size = { readonly width: number; readonly height: number };

/**
 * Natural sizes of the images seen while Kushi is open, by Note Path, so a
 * redraw or a note opened again reserves each one's place before it loads.
 * Kept in memory only, never in the vault or `.kushi/`.
 */
const naturalSizes = new Map<NotePath, Size>();

/**
 * The size to draw an image at: the size its embed asks for, a missing
 * height following the image's own proportions, else its natural size.
 * Undefined while that needs a natural size not known yet.
 */
const drawnSizeOf = (asked: ImageSize | undefined, natural: Size | undefined): Size | undefined => {
  if (asked === undefined) return natural;
  if (asked.height !== undefined) return { width: asked.width, height: asked.height };
  if (natural === undefined) return undefined;
  return { width: asked.width, height: (asked.width * natural.height) / natural.width };
};

/**
 * Draws `image` at the size its embed asks for. Its CSS keeps it within the
 * text column, and the aspect ratio keeps a shrunk one's proportions.
 */
const sizeImage = (image: HTMLImageElement, embed: Embed) => {
  const natural = { width: image.naturalWidth, height: image.naturalHeight };
  const size = drawnSizeOf(embed.size, natural) ?? natural;
  image.width = size.width;
  image.height = Math.round(size.height);
  image.style.aspectRatio = `${size.width} / ${size.height}`;
};

/** MIME types by extension; an SVG is drawn only with its own. */
const MIME_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  bmp: "image/bmp",
};

const mimeTypeOf = (path: NotePath): string =>
  MIME_TYPES[splitExtension(nameOf(path))[1].slice(1).toLowerCase()] ?? "";

/** Why a figure shows a box rather than its image. */
type Failure = "missing" | "unloadable";

const FAILURE_TEXT: Readonly<Record<Failure, string>> = {
  missing: "找不到",
  unloadable: "無法載入",
};

/** A file's bytes as an object URL, or why there is none. */
type Loaded = { readonly url: string } | { readonly failure: Failure };

/** An object URL for one file's bytes, shared by every figure that shows it. */
type SharedUrl = {
  readonly loaded: Promise<Loaded>;
  users: number;
};

/**
 * What a figure is drawn for. `waiting`: nothing yet, before the vault is
 * first listed; `notFound`: no file matches; `file`: the file it shows (or
 * fails to), whose shared URL it holds, `done` once it is drawn.
 */
type FigureState =
  | { readonly _tag: "waiting" }
  | { readonly _tag: "notFound" }
  | { readonly _tag: "file"; readonly path: NotePath; readonly done: boolean };

export type EmbedImages = {
  /** Fills the figures drawn since the last call and lets go of the ones no longer drawn. */
  readonly sync: () => void;
  readonly destroy: () => void;
};

/**
 * Draws the image of each embed into its figure (see `FIGURE_CLASS` in
 * render.ts): finds the file with the link resolver, reads its bytes,
 * and puts the `<img>` in only once it is decoded. A figure whose file is
 * not found, or cannot be read or decoded, shows a box saying so.
 *
 * Each file is read once while any figure shows it, and its object URL is
 * revoked when none does. A line redrawn with the same embed takes over the
 * old figure's image, so typing never reloads or flickers it. When the vault
 * is listed again, figures whose file was not found look again.
 */
export const attachEmbedImages = (root: HTMLElement, source: ImageSource): EmbedImages => {
  const urls = new Map<NotePath, SharedUrl>();
  const states = new Map<Element, FigureState>();

  const acquire = (path: NotePath): Promise<Loaded> => {
    const shared = urls.get(path);
    if (shared !== undefined) {
      shared.users += 1;
      return shared.loaded;
    }
    const loaded = source.read(path).then(
      (read): Loaded =>
        match(read, {
          Ok: ({ value }) => ({
            url: URL.createObjectURL(new Blob([value], { type: mimeTypeOf(path) })),
          }),
          Err: ({ error }) =>
            match(error, {
              FileNotFound: () => ({ failure: "missing" }),
              VaultAccessFailed: () => ({ failure: "unloadable" }),
            }),
        }),
    );
    urls.set(path, { loaded, users: 1 });
    return loaded;
  };

  const release = (path: NotePath) => {
    const shared = urls.get(path);
    if (shared === undefined) return;
    shared.users -= 1;
    if (shared.users > 0) return;
    urls.delete(path);
    void shared.loaded.then((loaded) => {
      if ("url" in loaded) URL.revokeObjectURL(loaded.url);
    });
  };

  const showFailure = (figure: HTMLElement, embed: Embed, failure: Failure) => {
    const box = document.createElement("span");
    box.className = FIGURE_FAILED_CLASS;
    box.append(`${FAILURE_TEXT[failure]} ${embed.target}`);
    figure.removeAttribute("style");
    figure.replaceChildren(box);
  };

  /**
   * Reserves the image's place while it loads, as far as its size is known:
   * from its embed's size, or the natural size it was seen at before.
   */
  const reserve = (figure: HTMLElement, embed: Embed, path: NotePath) => {
    const size = drawnSizeOf(embed.size, naturalSizes.get(path));
    const width = size?.width ?? embed.size?.width;
    if (width === undefined) return;
    figure.style.setProperty("--figure-width", `${width}px`);
    if (size !== undefined) figure.style.aspectRatio = `${size.width} / ${size.height}`;
  };

  const load = (figure: HTMLElement, embed: Embed, path: NotePath) => {
    const loading: FigureState = { _tag: "file", path, done: false };
    states.set(figure, loading);
    reserve(figure, embed, path);
    // Whether the figure is still drawn for this load, which then may finish.
    const stillFor = () => {
      if (states.get(figure) !== loading) return false;
      states.set(figure, { _tag: "file", path, done: true });
      return true;
    };
    void acquire(path).then(async (loaded) => {
      if ("failure" in loaded) {
        if (stillFor()) showFailure(figure, embed, loaded.failure);
        return;
      }
      const image = new Image();
      image.alt = "";
      image.draggable = false;
      image.src = loaded.url;
      const decoded = await fromPromise(
        () => image.decode(),
        (cause) => new ImageDecodeFailed(cause),
      );
      if (!stillFor()) return;
      match(decoded, {
        Ok: () => {
          naturalSizes.set(path, { width: image.naturalWidth, height: image.naturalHeight });
          sizeImage(image, embed);
          figure.removeAttribute("style");
          figure.replaceChildren(image);
        },
        Err: ({ error }) =>
          match(error, { ImageDecodeFailed: () => showFailure(figure, embed, "unloadable") }),
      });
    });
  };

  /**
   * Starts drawing `figure`: takes over a figure no longer drawn that shows
   * the same file, from `freed`, if there is one, so its image stays put.
   */
  const fill = (figure: HTMLElement, freed: Map<NotePath, HTMLElement[]>) => {
    const embed = embedOfFigure(figure);
    const files = source.files.current();
    if (files === undefined) {
      states.set(figure, { _tag: "waiting" });
      return;
    }
    const path = resolveLink(files, source.notePath, embed.target);
    if (path === undefined) {
      states.set(figure, { _tag: "notFound" });
      showFailure(figure, embed, "missing");
      return;
    }
    const old = freed.get(path)?.shift();
    if (old === undefined) {
      load(figure, embed, path);
      return;
    }
    const state = states.get(old);
    states.delete(old);
    if (state?._tag !== "file" || !state.done) {
      // Still loading: load again for the new figure, sharing the same read.
      load(figure, embed, path);
      release(path);
      return;
    }
    states.set(figure, state);
    figure.replaceChildren(...old.childNodes);
    // The embed's size may have changed with its source.
    if (figure.firstChild instanceof HTMLImageElement) sizeImage(figure.firstChild, embed);
  };

  const sync = () => {
    // Figures no longer drawn, by file, for the new ones to take over.
    const freed = new Map<NotePath, HTMLElement[]>();
    for (const [figure, state] of states) {
      if (figure.isConnected) continue;
      if (state._tag === "file" && figure instanceof HTMLElement) {
        freed.set(state.path, [...(freed.get(state.path) ?? []), figure]);
      } else {
        states.delete(figure);
      }
    }
    for (const figure of root.querySelectorAll<HTMLElement>(`.${FIGURE_CLASS}`)) {
      if (!states.has(figure)) fill(figure, freed);
    }
    for (const [path, figures] of freed) {
      for (const figure of figures) {
        states.delete(figure);
        release(path);
      }
    }
  };

  /** The vault was listed again: look again for the files not found, or not looked for yet. */
  const relisted = () => {
    for (const [figure, state] of states) {
      if (state._tag !== "file") states.delete(figure);
    }
    sync();
  };

  const unsubscribe = source.files.onChange(relisted);
  sync();

  return {
    sync,
    destroy: () => {
      unsubscribe();
      for (const state of states.values()) if (state._tag === "file") release(state.path);
      states.clear();
    },
  };
};
