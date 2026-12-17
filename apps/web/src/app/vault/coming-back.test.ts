import { expect, test } from "vitest";
import { createComingBack } from "./coming-back.ts";

test("a check that fails by a defect does not stop the checks of later comings back", async () => {
  const comingBack = createComingBack();
  let runs = 0;
  comingBack.checkTree(async () => {
    runs += 1;
    if (runs === 1) await Promise.reject(new Error("a defect"));
  });
  await expect(comingBack.run()).rejects.toThrow("a defect");
  await comingBack.run();
  expect(runs).toBe(2);
});
