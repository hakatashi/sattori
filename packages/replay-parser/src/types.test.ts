import { describe, expect, it } from "vitest";
import { emptySplit, toStageEndScores, type ReplayStageSplit } from "./types.js";

function splitsWithScores(...scores: number[]): ReplayStageSplit[] {
  return scores.map((score) => ({ ...emptySplit(), score }));
}

function scoresOf(splits: ReplayStageSplit[]): (number | null)[] {
  return splits.map((split) => split.score);
}

describe("toStageEndScores", () => {
  it("takes each stage's end score from the next split, and the last one from the total", () => {
    const splits = splitsWithScores(0, 100, 250);
    toStageEndScores(splits, 400);
    expect(scoresOf(splits)).toEqual([100, 250, 400]);
  });

  it("gives a single-stage replay the total score", () => {
    const splits = splitsWithScores(0);
    toStageEndScores(splits, 400);
    expect(scoresOf(splits)).toEqual([400]);
  });

  it("leaves the last split null when the total score is unknown", () => {
    const splits = splitsWithScores(0, 100);
    toStageEndScores(splits, null);
    expect(scoresOf(splits)).toEqual([100, null]);
  });
});
