import { describe, expect, it } from "vitest";
import type { JobStatus, PhaseEstimate } from "@sattori/shared";
import {
  computeOverallPercent,
  computeRemainingSeconds,
  isPhaseOverrun,
  OVERALL_PROGRESS_CAP_PERCENT,
  phaseEstimateOf,
  PHASE_OVERRUN_FACTOR,
  PHASE_OVERRUN_GRACE_SECONDS,
  RATE_BLEND_SECONDS,
  toRemainingMinutes,
  type PhasePosition,
} from "./jobProgressBudget.ts";

/** 合計1000秒。 */
const ESTIMATE: PhaseEstimate = {
  launching: 50,
  recordingStartup: 50,
  recording: 600,
  converting: 200,
  uploading: 100,
};

function at(status: JobStatus, overrides: Partial<PhasePosition> = {}): PhasePosition {
  return { status, elapsedSeconds: 0, progress: null, total: 1200, ...overrides };
}

describe("computeOverallPercent", () => {
  it("フェーズの順に進め、境目で後退しない", () => {
    const sequence = [
      at("queued"),
      at("launching"),
      at("launching", { elapsedSeconds: 999 }),
      at("recording"),
      at("recording", { elapsedSeconds: 999 }),
      at("recording", { progress: 1 }),
      at("recording", { progress: 600 }),
      at("recording", { progress: 1200 }),
      at("converting"),
      at("converting", { progress: 1200 }),
      at("uploading", { total: null }),
      at("uploading", { progress: 5e9, total: 5e9 }),
      at("done"),
    ].map((position) => computeOverallPercent(ESTIMATE, position));
    expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
    expect(sequence.at(-1)).toBe(100);
    expect(sequence.at(-2)).toBe(OVERALL_PROGRESS_CAP_PERCENT);
  });

  it("アップロードのサイズが見積もりと違っても、開始時点の位置は変わらない", () => {
    const small = computeOverallPercent(ESTIMATE, at("uploading", { progress: 0, total: 1 }));
    const large = computeOverallPercent(ESTIMATE, at("uploading", { progress: 0, total: 1e12 }));
    expect(small).toBeCloseTo(90);
    expect(large).toBe(small);
  });

  it("録画は、起動の分のあと尺の割合で進む", () => {
    expect(computeOverallPercent(ESTIMATE, at("recording", { progress: 600 }))).toBeCloseTo(40);
  });
});

describe("computeRemainingSeconds", () => {
  it("待機中は全フェーズの合計で、アップロードも含む", () => {
    expect(computeRemainingSeconds(ESTIMATE, at("queued"), null)).toBe(1000);
  });

  it("進捗が届くまでは経過時間で減り、見積もりを過ぎても以降のフェーズの分は残る", () => {
    expect(computeRemainingSeconds(ESTIMATE, at("launching", { elapsedSeconds: 20 }), null)).toBe(980);
    expect(computeRemainingSeconds(ESTIMATE, at("launching", { elapsedSeconds: 500 }), null)).toBe(950);
    expect(computeRemainingSeconds(ESTIMATE, at("recording", { elapsedSeconds: 500 }), null)).toBe(900);
  });

  it("実測の速度を、観測した長さに応じて混ぜる", () => {
    const half = at("recording", { progress: 600 });
    // 見積もりは0.5秒/単位。実測が2倍遅い(1秒/単位)。
    const observed = (observedSeconds: number) => ({ secondsPerUnit: 1, observedSeconds });
    expect(computeRemainingSeconds(ESTIMATE, half, null)).toBe(300 + 300);
    expect(computeRemainingSeconds(ESTIMATE, half, observed(RATE_BLEND_SECONDS / 2))).toBe(450 + 300);
    expect(computeRemainingSeconds(ESTIMATE, half, observed(RATE_BLEND_SECONDS * 5))).toBe(600 + 300);
  });

  it("アップロードは、サイズが届く前は見積もり、届いたら残りの割合で求める", () => {
    expect(computeRemainingSeconds(ESTIMATE, at("uploading", { total: null }), null)).toBe(100);
    expect(computeRemainingSeconds(ESTIMATE, at("uploading", { progress: 25, total: 100 }), null)).toBe(75);
  });

  it("終端状態では0", () => {
    expect(computeRemainingSeconds(ESTIMATE, at("done"), null)).toBe(0);
    expect(computeRemainingSeconds(ESTIMATE, at("failed"), null)).toBe(0);
  });
});

describe("phaseEstimateOf", () => {
  it("APIの見積もりを優先し、無ければタイトルの最初の段で見積もる", () => {
    expect(phaseEstimateOf({ game: "th11", replayInfo: null, phaseEstimate: ESTIMATE })).toBe(ESTIMATE);
    expect(phaseEstimateOf({ game: "th11", replayInfo: null }).recording).toBeGreaterThan(0);
  });
});

describe("toRemainingMinutes", () => {
  it("切り上げで、1分より小さくしない", () => {
    expect(toRemainingMinutes(61)).toBe(2);
    expect(toRemainingMinutes(60)).toBe(1);
    expect(toRemainingMinutes(0)).toBe(1);
  });
});

describe("isPhaseOverrun", () => {
  it("見積もりが無いフェーズでは疑わない", () => {
    expect(isPhaseOverrun(null, 10_000)).toBe(false);
  });

  it("係数と猶予を足した時間を超えたら疑う", () => {
    const limit = 100 * PHASE_OVERRUN_FACTOR + PHASE_OVERRUN_GRACE_SECONDS;
    expect(isPhaseOverrun(100, limit)).toBe(false);
    expect(isPhaseOverrun(100, limit + 1)).toBe(true);
  });
});
