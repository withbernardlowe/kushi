import { expect, test } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { solidPng } from "../editor/view/solid-png.ts";
import { shrinkImage } from "./shrink-image.ts";

type Colour = readonly [number, number, number];
const RED: Colour = [255, 0, 0];
const GREEN: Colour = [0, 255, 0];
const BLUE: Colour = [0, 0, 255];

/** A BMP `width` by `height`, each pixel as `colourAt` says, made byte by byte (see solid-png.ts). */
const bmp = (width: number, height: number, colourAt: (x: number, y: number) => Colour): Blob => {
  const row = Math.ceil((width * 3) / 4) * 4;
  const bytes = new Uint8Array(54 + row * height);
  const view = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [red, green, blue] = colourAt(x, y);
      // The bottom row first, blue first.
      bytes.set([blue, green, red], 54 + (height - 1 - y) * row + x * 3);
    }
  }
  return new Blob([bytes], { type: "image/bmp" });
};

/** The size of `image`, and which colour is the strongest at each corner and in the middle. */
const look = async (image: Blob) => {
  const bitmap = await createImageBitmap(image);
  const { width, height } = bitmap;
  const context =
    new OffscreenCanvas(width, height).getContext("2d") ?? panic("no canvas in this browser");
  context.drawImage(bitmap, 0, 0);
  const colourAt = (x: number, y: number) => {
    const [red = 0, green = 0, blue = 0] = context.getImageData(x, y, 1, 1).data;
    return red > green && red > blue ? "red" : green > blue ? "green" : "blue";
  };
  return {
    size: [width, height],
    colours: [
      [4, 4],
      [width - 5, 4],
      [width / 2, height / 2],
      [4, height - 5],
      [width - 5, height - 5],
    ].map(([x = 0, y = 0]) => colourAt(x, y)),
  };
};

const shrunk = async (image: Blob) => {
  const made = await shrinkImage(image);
  return made._tag === "Ok" ? made.value : panic("expected a thumbnail", made.error);
};

test("a wide image is cropped to its middle and scaled to fill 160 pixels square, a WebP", async () => {
  // 600 wide, 200 high: only the 200 in the middle are green.
  const image = bmp(600, 200, (x) => (x < 200 ? RED : x < 400 ? GREEN : BLUE));
  const thumbnail = await shrunk(image);
  expect(thumbnail.type).toBe("image/webp");
  expect(await look(thumbnail)).toEqual({
    size: [160, 160],
    colours: ["green", "green", "green", "green", "green"],
  });
});

test("a tall image is cropped to its middle; one smaller than a thumbnail is scaled up", async () => {
  const image = bmp(20, 60, (_, y) => (y < 20 ? RED : y < 40 ? GREEN : BLUE));
  expect(await look(await shrunk(image))).toEqual({
    size: [160, 160],
    colours: ["green", "green", "green", "green", "green"],
  });
});

test("content the browser cannot read is NotAnImage, and those asked for with it are made", async () => {
  const [broken, fine] = await Promise.all([
    shrinkImage(new Blob(["not an image"], { type: "image/png" })),
    shrinkImage(new Blob([solidPng(10, 10, BLUE)], { type: "image/png" })),
  ]);
  expect(broken).toMatchObject({ _tag: "Err", error: { _tag: "NotAnImage" } });
  expect(fine._tag).toBe("Ok");
});
