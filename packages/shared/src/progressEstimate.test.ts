import { describe, expect, it } from "vitest";
import { estimatePhases, totalPhaseSeconds } from "./progressEstimate.js";
import { RECORDING_PLANS, recordingPlanFor } from "./recordingPlan.js";
import type { GameId } from "./games.js";

const step = (game: GameId, id: string) => recordingPlanFor(game).find((s) => s.id === id)!;

describe("estimatePhases", () => {
  it("全タイトル・全段で、正の有限の秒数を返す", () => {
    for (const [game, steps] of Object.entries(RECORDING_PLANS)) {
      for (const s of steps!) {
        for (const [phase, seconds] of Object.entries(estimatePhases(game as GameId, s, 900))) {
          expect(Number.isFinite(seconds) && seconds > 0, `${game} ${s.id} ${phase}`).toBe(true);
        }
      }
    }
  });

  it("録画は尺÷段の実時間効率で、起動の分は尺によらない", () => {
    const home = step("th12", "home");
    const short = estimatePhases("th12", home, 100);
    const long = estimatePhases("th12", home, 1000);
    expect(long.recording).toBeCloseTo(1000 / home.estimatedRealtimeFactor!);
    expect(long.recordingStartup).toBe(short.recordingStartup);
    expect(long.launching).toBe(short.launching);
  });

  it("EC2は起動が長く、アップロードはほぼ一瞬", () => {
    const home = estimatePhases("th12", step("th12", "home"), 900);
    const ec2 = estimatePhases("th12", step("th12", "cpu-fs-2xl:eu-south-2"), 900);
    expect(ec2.launching).toBeGreaterThan(home.launching);
    expect(ec2.uploading).toBeLessThan(10);
    expect(home.uploading).toBeGreaterThan(30);
  });

  it("合計は全フェーズの和", () => {
    expect(
      totalPhaseSeconds({ launching: 1, recordingStartup: 2, recording: 3, converting: 4, uploading: 5 }),
    ).toBe(15);
  });
});
