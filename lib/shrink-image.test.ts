import { describe, expect, it } from "vitest";
import { fitWithin, shrinkImage } from "./shrink-image";

describe("shrinkImage", () => {
  it("scales large photos to the longest side and leaves small ones alone", () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it("refuses files that are not images", async () => {
    await expect(shrinkImage(new File(["x"], "a.txt", { type: "text/plain" }))).rejects.toThrow("image");
  });
});
