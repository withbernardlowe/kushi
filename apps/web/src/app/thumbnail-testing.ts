// What the tests of the note list's thumbnails (縮圖) look at.

/** The thumbnail in each row of the note list, by the note's name; undefined where there is none. */
export const thumbnailsShown = (): Record<string, HTMLImageElement | undefined> =>
  Object.fromEntries(
    Array.from(document.querySelectorAll(".note-list-row"), (row) => [
      row.querySelector(".note-list-name")?.textContent ?? "",
      row.querySelector("img") ?? undefined,
    ]),
  );

/** The colour in the middle of `image` as drawn: which of red, green and blue is the strongest. */
export const colourOf = async (image: HTMLImageElement | undefined): Promise<string> => {
  if (image === undefined) return "no image";
  await image.decode();
  const context = new OffscreenCanvas(1, 1).getContext("2d");
  if (context === null) return "no canvas";
  const { naturalWidth, naturalHeight } = image;
  context.drawImage(image, naturalWidth / 2, naturalHeight / 2, 1, 1, 0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
  const most = Math.max(red, green, blue);
  return most === red ? "red" : most === green ? "green" : "blue";
};
