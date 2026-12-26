import { describe, expect, it } from "vitest";
import { SUPPORTED_GAME_IDS } from "./games.js";
import type { GameId } from "./games.js";
import {
  captureModeOf,
  currentRecordingStep,
  durationSkippedStepIds,
  HOME_WORKER_GAME_IDS,
  initialCaptureMode,
  initialRecordingSpeed,
  PRIMARY_RECORDING_REGION,
  RECORDING_PLANS,
  recordingPlanFor,
  remainingRecordingSteps,
} from "./recordingPlan.js";
import type { RecordingStep } from "./recordingPlan.js";

/** 段を「id 速度 候補」の1行に縮めて、表と突き合わせやすくする。 */
function describeStep(step: RecordingStep): string {
  const speed = step.captureMode === "frameSync" ? "fs" : `x${Number(step.speed.toFixed(3))}`;
  if (step.kind === "home") {
    return `home ${speed}`;
  }
  return `${step.id} ${speed} ${step.instanceTypes.join(",")}`;
}

describe("RECORDING_PLANS", () => {
  it("1未満の倍率（低速録画）の段は無い（Issue #391）", () => {
    for (const [game, steps] of Object.entries(RECORDING_PLANS)) {
      for (const step of steps ?? []) {
        expect(step.speed, `${game} ${step.id}`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("録画対応タイトルすべてに段がある", () => {
    for (const game of SUPPORTED_GAME_IDS) {
      expect(recordingPlanFor(game).length, game).toBeGreaterThan(0);
    }
  });

  it("録画非対応タイトルは段を持たない", () => {
    expect(recordingPlanFor("th143")).toEqual([]);
  });

  it("段のidはタイトルの中で一意", () => {
    for (const [game, steps] of Object.entries(RECORDING_PLANS)) {
      const ids = steps!.map((step) => step.id);
      expect(new Set(ids).size, game).toBe(ids.length);
    }
  });

  it("frameSyncの段は速度1固定で、フレーム同期へ切り替え済みのタイトルは先頭が自宅（Issue #387・#390）", () => {
    const frameSyncTitles: string[] = [];
    for (const [game, steps] of Object.entries(RECORDING_PLANS)) {
      for (const step of steps!) {
        if (step.captureMode === "frameSync") {
          expect(step.speed, `${game} ${step.id}`).toBe(1);
        }
      }
      if (steps!.some((step) => step.captureMode === "frameSync")) {
        frameSyncTitles.push(game);
        expect(steps![0]!.id, game).toBe("home");
        expect(steps![0]!.captureMode, game).toBe("frameSync");
      }
    }
    // 全タイトルが切り替え済み（Issue #390）。
    expect(frameSyncTitles.sort()).toEqual([
      "th06",
      "th06c",
      "th07",
      "th08",
      "th09",
      "th10",
      "th11",
      "th12",
      "th128",
      "th13",
      "th14",
      "th15",
      "th16",
      "th20",
      "th06nc",
    ].sort());
  });

  it("frameSyncのEC2の段は実測した実時間効率（estimatedRealtimeFactor）を持つ", () => {
    for (const [game, steps] of Object.entries(RECORDING_PLANS)) {
      for (const step of steps!) {
        if (step.captureMode === "frameSync") {
          expect(step.estimatedRealtimeFactor, `${game} ${step.id}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("EC2の段のリージョンは一次リージョンだけ（Issue #472）", () => {
    for (const steps of Object.values(RECORDING_PLANS)) {
      for (const step of steps!) {
        if (step.kind !== "ec2") continue;
        expect(step.region).toBe(PRIMARY_RECORDING_REGION);
      }
    }
  });

  it("GPUの段は無く、廃止した段のid（gpu:*）も使い回さない（Issue #500）", () => {
    for (const [game, steps] of Object.entries(RECORDING_PLANS)) {
      for (const step of steps!) {
        expect(step.id, game).not.toMatch(/^gpu:/);
        expect(step.captureMode, game).toBe("frameSync");
        if (step.kind === "ec2") {
          expect(step.platform, game).toBe("cpu");
        }
      }
    }
  });

  it.each<[GameId[], string[]]>([
    [
      // 640x480とth06nc: .2xlarge帯が先（Issue #390、0078・0081）。
      ["th06", "th06c", "th07", "th08", "th09", "th10", "th11", "th12", "th128", "th13", "th06nc"],
      [
        "home fs",
        "cpu-fs-2xl:eu-south-2 fs c7i.2xlarge,c7a.2xlarge,m7i.2xlarge",
        "cpu-fs-4xl:eu-south-2 fs c7i.4xlarge",
      ],
    ],
    [
      // 1280x960のタイトルは4xlarge帯が先。
      ["th14", "th15", "th16", "th20"],
      [
        "home fs",
        "cpu-fs-4xl:eu-south-2 fs c7i.4xlarge",
        "cpu-fs-2xl:eu-south-2 fs c7i.2xlarge,c7a.2xlarge,m7i.2xlarge",
      ],
    ],
  ])("%j の段", (games, expected) => {
    for (const game of games) {
      expect(recordingPlanFor(game).map(describeStep), game).toEqual(expected);
    }
  });
});

describe("currentRecordingStep / remainingRecordingSteps", () => {
  it("使い切った段を飛ばす", () => {
    const job = { game: "th20" as const, capacityExhaustedTargets: ["home", "cpu-fs-4xl:eu-south-2"] };
    expect(currentRecordingStep(job)?.id).toBe("cpu-fs-2xl:eu-south-2");
    expect(remainingRecordingSteps(job).map((step) => step.id)).toEqual(["cpu-fs-2xl:eu-south-2"]);
  });

  it("撤去したGPUの段の記録が残っていても、残りの段の判定に影響しない（Issue #472・#500）", () => {
    const steps = (capacityExhaustedTargets: string[]) =>
      remainingRecordingSteps({ game: "th20", capacityExhaustedTargets }).map((step) => step.id);
    expect(steps(["home", "gpu:eu-south-2", "gpu:eu-north-1"])).toEqual(steps(["home"]));
  });

  it("全段を使い切ったら null", () => {
    const job = {
      game: "th08" as const,
      capacityExhaustedTargets: ["home", "cpu-fs-2xl:eu-south-2", "cpu-fs-4xl:eu-south-2"],
    };
    expect(currentRecordingStep(job)).toBeNull();
  });
});

describe("initialRecordingSpeed", () => {
  it("最初の段の速度", () => {
    expect(initialRecordingSpeed({ game: "th08" })).toBe(1); // 先頭は自宅のフレーム同期
    expect(initialRecordingSpeed({ game: "th20" })).toBe(1); // 先頭は自宅のフレーム同期
    expect(initialRecordingSpeed({ game: "th06nc" })).toBe(1);
  });

  it("録画非対応タイトルは等倍", () => {
    expect(initialRecordingSpeed({ game: "th143" })).toBe(1);
  });
});

describe("HOME_WORKER_GAME_IDS", () => {
  it("全タイトルが自宅の段を持つ（GPU描画が要るタイトルも、フレーム同期なら自宅で録れる、0079・0081）", () => {
    for (const game of SUPPORTED_GAME_IDS) {
      expect(HOME_WORKER_GAME_IDS, game).toContain(game);
    }
  });
});
