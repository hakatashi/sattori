import { describe, expect, it } from "vitest";
import {
  normalizeRecordingSpeed,
  recordingSpeedOf,
} from "./recordingSpeed.js";

describe("normalizeRecordingSpeed / recordingSpeedOf", () => {
  it("1〜4はそのまま、それ以外は等倍", () => {
    for (const speed of [1, 2, 3, 4]) {
      expect(normalizeRecordingSpeed(speed)).toBe(speed);
    }
    for (const bad of [0, 5, 1.5, -2, "2", null, undefined]) {
      expect(normalizeRecordingSpeed(bad)).toBe(1);
    }
  });

  it("recordingSpeedを持たない旧ジョブは等倍", () => {
    expect(recordingSpeedOf(undefined)).toBe(1);
    expect(recordingSpeedOf({})).toBe(1);
    expect(recordingSpeedOf({ recordingSpeed: 3 })).toBe(3);
  });
});

describe("低速録画（廃止、Issue #391）", () => {
  it("古いジョブレコードの低速の値は等倍へ丸める", () => {
    expect(normalizeRecordingSpeed(1 / 2)).toBe(1);
    expect(normalizeRecordingSpeed(1 / 3)).toBe(1);
    expect(recordingSpeedOf({ recordingSpeed: 1 / 2 })).toBe(1);
  });
});
