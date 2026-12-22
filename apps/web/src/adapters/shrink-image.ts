// Scales images down to thumbnails (縮圖) in the browser, for a vault with
// no Kushi server to make them (local mode, 本機模式).
import { type AsyncResult, err, ok } from "@kushi/core/lib/result/index.ts";
import type { ShrinkAnswer, ShrinkRequest } from "./shrink-image-worker.ts";

/** The browser cannot read the content as an image. */
export class NotAnImage {
  readonly _tag = "NotAnImage";
}

/** The worker that scales images could not run; another try may work. */
export class ShrinkFailed {
  readonly _tag = "ShrinkFailed";
}

type Shrunk = Awaited<AsyncResult<Blob, NotAnImage | ShrinkFailed>>;

/** The worker, once an image was first scaled, and what waits for its answers, by the request's id. */
let running:
  | { readonly worker: Worker; readonly waiting: Map<number, (shrunk: Shrunk) => void> }
  | undefined;
let lastId = 0;

const start = () => {
  const worker = new Worker(new URL("./shrink-image-worker.ts", import.meta.url), {
    type: "module",
  });
  const waiting = new Map<number, (shrunk: Shrunk) => void>();
  worker.addEventListener("message", ({ data }: MessageEvent<ShrinkAnswer>) => {
    const { id, thumbnail } = data;
    waiting.get(id)?.(thumbnail === undefined ? err(new NotAnImage()) : ok(thumbnail));
    waiting.delete(id);
  });
  // Its script did not load, as when the app was deployed anew: the next image starts another.
  worker.addEventListener("error", () => {
    running = undefined;
    worker.terminate();
    for (const answer of waiting.values()) answer(err(new ShrinkFailed()));
    waiting.clear();
  });
  return { worker, waiting };
};

/** The thumbnail of `image`: `THUMBNAIL_SIZE` pixels square, a WebP, the image cropped to fill it. */
export const shrinkImage = (image: Blob): AsyncResult<Blob, NotAnImage | ShrinkFailed> => {
  running ??= start();
  const { worker, waiting } = running;
  lastId += 1;
  const request: ShrinkRequest = { id: lastId, image };
  return new Promise((resolve) => {
    waiting.set(request.id, resolve);
    worker.postMessage(request);
  });
};
