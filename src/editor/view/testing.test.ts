import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "../../lib/result/index.ts";
import { mountForTest, placeCaret, solidPng, unmountAll, whileRunning } from "./testing.ts";

afterEach(unmountAll);

describe("a long input loop that times out", () => {
  // Times out on purpose, so it is expected to fail; what this checks is
  // that the test after it still gets only its own input.
  test.fails("stops sending input once its test has timed out", async ({ signal }) => {
    const view = mountForTest("");
    for (const _ of whileRunning(signal, 1000)) await userEvent.keyboard("x");
    expect(view.text()).toHaveLength(1000);
  }, 300);

  test("leaves the tests after it alone", async () => {
    const view = mountForTest("");
    await placeCaret(view, 0, 0);
    await userEvent.keyboard("ab");
    await view.settled();
    expect(view.text()).toBe("ab");
  });
});

/** The size of the image `bytes` decode to, and the colour of its middle pixel. */
const decode = async (
  bytes: Uint8Array<ArrayBuffer>,
): Promise<{ width: number; height: number; middle: number[] }> => {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d") ?? panic("no 2d context");
  context.drawImage(bitmap, 0, 0);
  const pixel = context.getImageData(
    Math.floor(bitmap.width / 2),
    Math.floor(bitmap.height / 2),
    1,
    1,
  );
  return { width: bitmap.width, height: bitmap.height, middle: [...pixel.data] };
};

describe("solidPng", () => {
  // It is made at once, not with the canvas: under load, OffscreenCanvas's
  // convertToBlob was seen never to resolve (#143).
  test("is ready without waiting", () => {
    expect(solidPng(4, 3)).toBeInstanceOf(Uint8Array);
  });

  test("decodes to an image of its size, filled with its colour", async () => {
    expect(await decode(solidPng(40, 30, [138, 106, 74]))).toEqual({
      width: 40,
      height: 30,
      middle: [138, 106, 74, 255],
    });
  });

  test("is black when given no colour", async () => {
    expect((await decode(solidPng(5, 5))).middle).toEqual([0, 0, 0, 255]);
  });

  test("holds an image larger than one stored deflate block", async () => {
    const { width, height } = await decode(solidPng(2000, 1000));
    expect({ width, height }).toEqual({ width: 2000, height: 1000 });
  });
});
