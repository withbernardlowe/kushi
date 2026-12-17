import {
  markdownDestinationPath,
  percentDecoded,
  resolveLink,
  resolveMarkdownDestination,
} from "@kushi/core/core/links/index.ts";
import {
  imageMimeTypeOf,
  nameOf,
  type NotePath,
  type ReadBytesError,
} from "@kushi/core/core/vault/index.ts";
import { type AsyncResult, fromPromise, match } from "@kushi/core/lib/result/index.ts";
import type { Embed, ImageSize } from "@kushi/core/editor/core/index.ts";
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
 * Where an image comes from: `vault:` and its Note Path, or `web:` and its
 * URL. Figures that show the same image share it by this key.
 */
type ImageKey = `vault:${string}` | `web:${string}`;

/**
 * Natural sizes of the images seen while Kushi is open, by where they come
 * from, so a redraw or a note opened again reserves each one's place before
 * it loads. Kept in memory only, never in the vault or `.kushi/`.
 */
const naturalSizes = new Map<ImageKey, Size>();

/**
 * Schemes a web image may load from, as `link.ts` limits what a link opens.
 * Anything else, such as `javascript:` or `file:`, cannot be loaded.
 */
const LOADABLE_PROTOCOLS = new Set(["http:", "https:"]);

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

/** Why a figure shows a box rather than its image. */
type Failure = "missing" | "unloadable";

const FAILURE_TEXT: Readonly<Record<Failure, string>> = {
  missing: "找不到",
  unloadable: "無法載入",
};

/**
 * The name a box says it cannot show: the file name the embed writes, `%XX`
 * decoded in a Markdown destination; for a web image, the URL's file name,
 * else its host, else the URL as written.
 */
const nameShownFor = (embed: Embed): string => {
  if (embed.syntax === "wiki") return nameOf(embed.target);
  if (embed.syntax === "markdown") return nameOf(markdownDestinationPath(embed.target));
  const url = URL.parse(embed.target);
  if (url === null) return embed.target;
  const name = percentDecoded(nameOf(url.pathname));
  return name !== "" ? name : url.hostname !== "" ? url.hostname : embed.target;
};

/**
 * A URL to draw an image from: an object URL for a file's bytes, to revoke
 * once no figure shows it, or a web image's own; or why there is none.
 */
type Loaded =
  | { readonly _tag: "ObjectUrl"; readonly url: string }
  | { readonly _tag: "WebUrl"; readonly url: string }
  | { readonly _tag: "Failed"; readonly failure: Failure };

/**
 * A URL for one image, shared by every figure that shows it: an object URL
 * for a file's bytes, revoked once no figure shows it, or a web image's own.
 */
type SharedUrl = {
  readonly loaded: Promise<Loaded>;
  users: number;
};

/** An image to draw: where it comes from, and how to get a URL for it. */
type ImageOrigin = {
  readonly _tag: "ImageOrigin";
  readonly key: ImageKey;
  readonly open: () => Promise<Loaded>;
};

/**
 * Where the image of an embed comes from; `Waiting` before the vault is
 * listed, or `Failed` with the failure to show instead.
 */
type Origin =
  | ImageOrigin
  | { readonly _tag: "Waiting" }
  | { readonly _tag: "Failed"; readonly failure: Failure };

/**
 * How far an image has come: `loading`; `drawn`, the image or a box saying
 * it cannot be loaded; `missing`, a box saying the file listed was not
 * there when read, which the next listing reads again.
 */
type ImagePhase = "loading" | "drawn" | "missing";

/**
 * What a figure is drawn for. `waiting`: nothing yet, before the vault is
 * first listed; `notFound`: no file matches, or a web image's scheme may not
 * load; `image`: the image it shows (or fails to), whose shared URL it holds.
 */
type FigureState =
  | { readonly _tag: "waiting" }
  | { readonly _tag: "notFound" }
  | { readonly _tag: "image"; readonly key: ImageKey; readonly phase: ImagePhase };

export type EmbedImages = {
  /** Fills the figures drawn since the last call and lets go of the ones no longer drawn. */
  readonly sync: () => void;
  readonly destroy: () => void;
};

/**
 * Draws the image of each embed into its figure (see `FIGURE_CLASS` in
 * render.ts): finds the file with the link resolver and reads its bytes, or
 * takes a web image's URL as it is, and puts the `<img>` in only once it is
 * decoded. A figure whose file is not found, or cannot be read or decoded,
 * or whose web image may not or does not load, shows a box saying so.
 *
 * Each file is read once while any figure shows it, and its object URL is
 * revoked when none does. A line redrawn with the same embed takes over the
 * old figure's image, so typing never reloads or flickers it. When the vault
 * is listed again, figures whose file was not found look again.
 */
export const attachEmbedImages = (root: HTMLElement, source: ImageSource): EmbedImages => {
  const urls = new Map<ImageKey, SharedUrl>();
  const states = new Map<Element, FigureState>();

  const acquire = (origin: ImageOrigin): Promise<Loaded> => {
    const shared = urls.get(origin.key);
    if (shared !== undefined) {
      shared.users += 1;
      return shared.loaded;
    }
    const loaded = origin.open();
    urls.set(origin.key, { loaded, users: 1 });
    return loaded;
  };

  const fromVault = (path: NotePath): ImageOrigin => ({
    _tag: "ImageOrigin",
    key: `vault:${path}`,
    open: () =>
      source.read(path).then((read): Loaded =>
        match(read, {
          Ok: ({ value }) => ({
            _tag: "ObjectUrl",
            url: URL.createObjectURL(new Blob([value], { type: imageMimeTypeOf(path) ?? "" })),
          }),
          Err: ({ error }) =>
            match(error, {
              FileNotFound: () => ({ _tag: "Failed", failure: "missing" }),
              VaultAccessFailed: () => ({ _tag: "Failed", failure: "unloadable" }),
            }),
        }),
      ),
  });

  const fromWeb = (url: string): ImageOrigin => ({
    _tag: "ImageOrigin",
    key: `web:${url}`,
    open: () => Promise.resolve({ _tag: "WebUrl", url }),
  });

  const release = (key: ImageKey) => {
    const shared = urls.get(key);
    if (shared === undefined) return;
    shared.users -= 1;
    if (shared.users > 0) return;
    urls.delete(key);
    void shared.loaded.then((loaded) => {
      if (loaded._tag === "ObjectUrl") URL.revokeObjectURL(loaded.url);
    });
  };

  const showFailure = (figure: HTMLElement, embed: Embed, failure: Failure) => {
    const box = document.createElement("span");
    box.className = FIGURE_FAILED_CLASS;
    box.append(`${FAILURE_TEXT[failure]} ${nameShownFor(embed)}`);
    figure.removeAttribute("style");
    figure.replaceChildren(box);
  };

  /**
   * Reserves the image's place while it loads, as far as its size is known:
   * from its embed's size, or the natural size it was seen at before.
   */
  const reserve = (figure: HTMLElement, embed: Embed, key: ImageKey) => {
    const size = drawnSizeOf(embed.size, naturalSizes.get(key));
    const width = size?.width ?? embed.size?.width;
    if (width === undefined) return;
    figure.style.setProperty("--figure-width", `${width}px`);
    if (size !== undefined) figure.style.aspectRatio = `${size.width} / ${size.height}`;
  };

  const load = (figure: HTMLElement, embed: Embed, origin: ImageOrigin) => {
    const { key } = origin;
    const loading: FigureState = { _tag: "image", key, phase: "loading" };
    states.set(figure, loading);
    reserve(figure, embed, key);
    // Whether the figure is still drawn for this load, which then may finish.
    const stillFor = (phase: Exclude<ImagePhase, "loading">) => {
      if (states.get(figure) !== loading) return false;
      states.set(figure, { _tag: "image", key, phase });
      return true;
    };
    void acquire(origin).then(async (loaded) => {
      if (loaded._tag === "Failed") {
        const phase = loaded.failure === "missing" ? "missing" : "drawn";
        if (stillFor(phase)) showFailure(figure, embed, loaded.failure);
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
      if (!stillFor("drawn")) return;
      match(decoded, {
        Ok: () => {
          naturalSizes.set(key, { width: image.naturalWidth, height: image.naturalHeight });
          sizeImage(image, embed);
          figure.removeAttribute("style");
          figure.replaceChildren(image);
        },
        Err: ({ error }) =>
          match(error, { ImageDecodeFailed: () => showFailure(figure, embed, "unloadable") }),
      });
    });
  };

  const originOf = (embed: Embed): Origin => {
    if (embed.syntax === "web") {
      const url = URL.parse(embed.target);
      return url !== null && LOADABLE_PROTOCOLS.has(url.protocol)
        ? fromWeb(url.href)
        : { _tag: "Failed", failure: "unloadable" };
    }
    const files = source.files.current();
    if (files === undefined) return { _tag: "Waiting" };
    const resolve = embed.syntax === "wiki" ? resolveLink : resolveMarkdownDestination;
    const path = resolve(files, source.notePath, embed.target);
    return path === undefined ? { _tag: "Failed", failure: "missing" } : fromVault(path);
  };

  /**
   * Draws the image of `origin` into `figure`: takes over a figure no longer
   * drawn that shows the same image, from `freed`, if there is one, so its
   * image stays put.
   */
  const takeOverOrLoad = (
    figure: HTMLElement,
    embed: Embed,
    origin: ImageOrigin,
    freed: Map<ImageKey, HTMLElement[]>,
  ) => {
    const old = freed.get(origin.key)?.shift();
    if (old === undefined) {
      load(figure, embed, origin);
      return;
    }
    const state = states.get(old);
    states.delete(old);
    if (state?._tag !== "image" || state.phase === "loading") {
      // Still loading: load again for the new figure, sharing the same read.
      load(figure, embed, origin);
      release(origin.key);
      return;
    }
    states.set(figure, state);
    figure.replaceChildren(...old.childNodes);
    // The embed's size may have changed with its source.
    if (figure.firstChild instanceof HTMLImageElement) sizeImage(figure.firstChild, embed);
  };

  /**
   * Starts drawing `figure`: its image, or what stands in for it.
   */
  const fill = (figure: HTMLElement, freed: Map<ImageKey, HTMLElement[]>) => {
    const embed = embedOfFigure(figure);
    match(originOf(embed), {
      Waiting: () => states.set(figure, { _tag: "waiting" }),
      Failed: ({ failure }) => {
        states.set(figure, { _tag: "notFound" });
        showFailure(figure, embed, failure);
      },
      ImageOrigin: (origin) => takeOverOrLoad(figure, embed, origin, freed),
    });
  };

  const sync = () => {
    // Figures no longer drawn, by image, for the new ones to take over.
    const freed = new Map<ImageKey, HTMLElement[]>();
    for (const [figure, state] of states) {
      if (figure.isConnected) continue;
      if (state._tag === "image" && figure instanceof HTMLElement) {
        freed.set(state.key, [...(freed.get(state.key) ?? []), figure]);
      } else {
        states.delete(figure);
      }
    }
    for (const figure of root.querySelectorAll<HTMLElement>(`.${FIGURE_CLASS}`)) {
      if (!states.has(figure)) fill(figure, freed);
    }
    for (const [key, figures] of freed) {
      for (const figure of figures) {
        states.delete(figure);
        release(key);
      }
    }
  };

  /**
   * The vault was listed again: look again for the files not found, not
   * looked for yet, or found but gone when read.
   */
  const relisted = () => {
    for (const [figure, state] of states) {
      if (state._tag === "image" && state.phase !== "missing") continue;
      states.delete(figure);
      // Every figure gone with this file lets go of it, so it is read afresh.
      if (state._tag === "image") release(state.key);
    }
    sync();
  };

  const unsubscribe = source.files.onChange(relisted);
  sync();

  return {
    sync,
    destroy: () => {
      unsubscribe();
      for (const state of states.values()) if (state._tag === "image") release(state.key);
      states.clear();
    },
  };
};
