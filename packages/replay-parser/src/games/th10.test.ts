import { describe, expect, it } from "vitest";
import { th10SaveCount } from "./th10.js";

/** A stage holding `frames` frames of input, as the game lays it out. */
function stage(frames: number, storedMultiple: number) {
  return { frameCount: frames * storedMultiple, dataSize: frames * 6 + Math.ceil(frames / 30) };
}

describe("th10SaveCount", () => {
  it.each([1, 2, 3, 4])("recognizes a stage count multiplied by %i", (multiple) => {
    // Lengths around the one-fps-byte-per-30-frames boundary.
    expect(th10SaveCount([stage(1, multiple), stage(30, multiple), stage(8451, multiple)])).toBe(multiple);
  });

  it("returns null when a count is not a whole multiple of the data", () => {
    expect(th10SaveCount([{ frameCount: 12000, dataSize: stage(8451, 1).dataSize }])).toBeNull();
    expect(th10SaveCount([{ frameCount: 4000, dataSize: stage(8451, 1).dataSize }])).toBeNull();
  });

  it("returns null when the stages disagree", () => {
    expect(th10SaveCount([stage(8451, 2), stage(11001, 1)])).toBeNull();
  });

  it("returns null without any stage, or for an empty one", () => {
    expect(th10SaveCount([])).toBeNull();
    expect(th10SaveCount([{ frameCount: 0, dataSize: 0 }])).toBeNull();
  });
});
