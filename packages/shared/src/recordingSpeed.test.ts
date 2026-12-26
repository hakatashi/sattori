import { describe, expect, it } from "vitest";
import {
  COMPLETION_ESTIMATE,
  estimateRecordingCompletionSeconds,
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

describe("estimateRecordingCompletionSeconds", () => {
  it("固定分+録画+変換で、録画は段の実時間効率で伸縮する", () => {
    const fixed = COMPLETION_ESTIMATE.overheadSeconds + 1200 * COMPLETION_ESTIMATE.convertRatio;
    expect(estimateRecordingCompletionSeconds(1200, 2)).toBeCloseTo(fixed + 600);
    expect(estimateRecordingCompletionSeconds(1200, 0.5)).toBeCloseTo(fixed + 2400);
  });

  it("実時間効率が分からなければ、尺と同じ時間で録れるとみなす", () => {
    const expected = COMPLETION_ESTIMATE.overheadSeconds + 1200 + 1200 * COMPLETION_ESTIMATE.convertRatio;
    expect(estimateRecordingCompletionSeconds(1200)).toBeCloseTo(expected);
    expect(estimateRecordingCompletionSeconds(1200, 0)).toBeCloseTo(expected);
  });
});

describe("低速録画（廃止、Issue #391）", () => {
  it("古いジョブレコードの低速の値は等倍へ丸める", () => {
    expect(normalizeRecordingSpeed(1 / 2)).toBe(1);
    expect(normalizeRecordingSpeed(1 / 3)).toBe(1);
    expect(recordingSpeedOf({ recordingSpeed: 1 / 2 })).toBe(1);
  });
});
