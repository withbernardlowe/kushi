// The worker that scales images down to thumbnails (縮圖) for
// shrink-image.ts, off the main thread: drawing a photo of many megapixels
// small would hold up scrolling.
import { fromPromise } from "@kushi/core/lib/result/index.ts";
import { THUMBNAIL_SIZE } from "@kushi/core/sync/thumbnails.ts";

/** An image to scale down, as shrink-image.ts asks for it. */
export type ShrinkRequest = { readonly id: number; readonly image: Blob };
/** The thumbnail of the image asked for as `id`; undefined when it is no image the browser can read. */
export type ShrinkAnswer = { readonly id: number; readonly thumbnail: Blob | undefined };

/** The image cropped to a square and scaled to fill it, as the Kushi server makes one; an animation's first frame. */
const thumbnailOf = async (image: Blob): Promise<Blob | undefined> => {
  const bitmap = await createImageBitmap(image);
  const context = new OffscreenCanvas(THUMBNAIL_SIZE, THUMBNAIL_SIZE).getContext("2d");
  if (context === null) return undefined;
  const side = Math.min(bitmap.width, bitmap.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    THUMBNAIL_SIZE,
    THUMBNAIL_SIZE,
  );
  bitmap.close();
  return context.canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
};

self.addEventListener("message", (event: MessageEvent<ShrinkRequest>) => {
  const { id, image } = event.data;
  void fromPromise(
    () => thumbnailOf(image),
    () => undefined,
  ).then((made) => {
    const answer: ShrinkAnswer = { id, thumbnail: made._tag === "Ok" ? made.value : undefined };
    self.postMessage(answer);
  });
});
