import { describe, expect, it } from "vitest";
import type { JobRecord } from "@sattori/shared";
import type { ApiConfig } from "./config.js";
import { buildWorkerEnv, redactWorkerEnv } from "./workerEnv.js";

const config = {
  uploadBucket: "up-bucket",
  outputBucket: "out-bucket",
  titleAssetsBucket: "title-assets",
  jobsTable: "sattori-jobs",
  workersTable: "sattori-workers",
  logGroup: "/sattori/worker",
  workerImage: "123456789012.dkr.ecr.eu-south-2.amazonaws.com/sattori-worker:latest",
  ec2: {
    region: "eu-south-2",
    subnetIds: ["subnet-a"],
    launchTemplateId: "lt-1",
  },
} as unknown as ApiConfig;

const job = {
  jobId: "job-1",
  game: "th20",
  replayKey: "replays/abc.rpy",
  options: { watermark: true, th10BugfixMarisaB: false, th06ncHighResolution: false },
  estimatedDurationSeconds: 1757,
} as unknown as JobRecord;

describe("buildWorkerEnv", () => {
  it("常に CAPTURE_MODE=frame_sync を渡し、廃止した実時間の録画の変数は渡さない(Issue #501)", () => {
    // 倍速・実時間で録った過去のジョブの再実行でも同じ。
    const legacy = {
      ...job,
      options: { ...job.options, captureMode: "realtime", recordingSpeed: 3 },
    } as unknown as JobRecord;
    for (const candidate of [job, legacy]) {
      const env = buildWorkerEnv(config, candidate, "task-token", { spotInterruptionWatch: true });

      expect(env.CAPTURE_MODE).toBe("frame_sync");
      expect(env.FPS_LIMIT_TARGET_HZ).toBeUndefined();
      expect(env.SPEED_HACK_MULTIPLIER).toBeUndefined();
      expect(env.GPU_WORKER).toBeUndefined();
    }
  });

  it("spotInterruptionWatch が有効なら SPOT_INTERRUPTION_WATCH を付ける(EC2起動時)", () => {
    const env = buildWorkerEnv(config, job, "task-token", { spotInterruptionWatch: true });

    expect(env.SPOT_INTERRUPTION_WATCH).toBe("1");
  });

  it("spotInterruptionWatch が無効なら SPOT_INTERRUPTION_WATCH を付けない(自宅ワーカー起動時、Issue #96)", () => {
    const env = buildWorkerEnv(config, job, "task-token", { spotInterruptionWatch: false });

    expect(env.SPOT_INTERRUPTION_WATCH).toBeUndefined();
  });

  it("th10BugfixMarisaB が有効なら EC2/自宅どちらでも TH10_BUGFIX_MARISA_B を付ける", () => {
    const jobWithBugfix = {
      ...job,
      options: { ...job.options, th10BugfixMarisaB: true },
    } as unknown as JobRecord;

    const env = buildWorkerEnv(config, jobWithBugfix, "task-token", { spotInterruptionWatch: false });

    expect(env.TH10_BUGFIX_MARISA_B).toBe("1");
  });

  it("th10BugfixMarisaB が無効なら TH10_BUGFIX_MARISA_B を付けない", () => {
    const env = buildWorkerEnv(config, job, "task-token", { spotInterruptionWatch: false });

    expect(env.TH10_BUGFIX_MARISA_B).toBeUndefined();
  });

  it("th06nc なら TH06NC_LANGUAGE に選ばれた言語を渡す(Issue #378)", () => {
    const th06nc = {
      ...job,
      game: "th06nc",
      options: { ...job.options, th06ncLanguage: "koreana" },
    } as unknown as JobRecord;

    const env = buildWorkerEnv(config, th06nc, "task-token", { spotInterruptionWatch: false });

    expect(env.TH06NC_LANGUAGE).toBe("koreana");
  });

  it("th06nc でも言語の指定が無い(オプション導入前の)ジョブは japanese を渡す", () => {
    const th06nc = { ...job, game: "th06nc" } as unknown as JobRecord;

    const env = buildWorkerEnv(config, th06nc, "task-token", { spotInterruptionWatch: false });

    expect(env.TH06NC_LANGUAGE).toBe("japanese");
  });

  it("th06nc 以外には TH06NC_LANGUAGE を付けない", () => {
    const env = buildWorkerEnv(config, job, "task-token", { spotInterruptionWatch: false });

    expect(env.TH06NC_LANGUAGE).toBeUndefined();
  });

  it("redactWorkerEnv は TASK_TOKEN だけを落とし、ほかの変数は残す", () => {
    const env = buildWorkerEnv(config, job, "task-token", { spotInterruptionWatch: false });

    const redacted = redactWorkerEnv(env);

    expect(redacted.TASK_TOKEN).toBeUndefined();
    expect(redacted.CAPTURE_MODE).toBe("frame_sync");
  });

  it("replayInfo.score があればリプレイずれ検証用に EXPECTED_SCORE を付ける(Issue #103)", () => {
    const jobWithScore = {
      ...job,
      replayInfo: { score: 481237400 },
    } as unknown as JobRecord;

    const env = buildWorkerEnv(config, jobWithScore, "task-token", { spotInterruptionWatch: false });

    expect(env.EXPECTED_SCORE).toBe("481237400");
  });

  it("replayInfo.finalStageScore があれば EXPECTED_FINAL_STAGE_SCORE を付け、無ければ付けない", () => {
    const opts = { spotInterruptionWatch: false };
    const withFinal = { ...job, replayInfo: { score: 45621640, finalStageScore: 45621660 } } as unknown as JobRecord;
    expect(buildWorkerEnv(config, withFinal, "task-token", opts).EXPECTED_FINAL_STAGE_SCORE).toBe("45621660");

    const legacy = { ...job, replayInfo: { score: 45621640 } } as unknown as JobRecord;
    expect(buildWorkerEnv(config, legacy, "task-token", opts).EXPECTED_FINAL_STAGE_SCORE).toBeUndefined();
    const nullFinal = { ...job, replayInfo: { score: 45621640, finalStageScore: null } } as unknown as JobRecord;
    expect(buildWorkerEnv(config, nullFinal, "task-token", opts).EXPECTED_FINAL_STAGE_SCORE).toBeUndefined();
  });

  it("1080pオプションが残った旧レコードでも TH06NC_RESOLUTION を付けない（Issue #317で廃止）", () => {
    const jobWithHighRes = {
      ...job,
      game: "th06nc",
      options: { ...job.options, th06ncHighResolution: true },
    } as unknown as JobRecord;

    const env = buildWorkerEnv(config, jobWithHighRes, "task-token", { spotInterruptionWatch: false });

    expect(env.TH06NC_RESOLUTION).toBeUndefined();
  });

  it("replayInfo が無い/score が未取得なら EXPECTED_SCORE を付けない", () => {
    const envWithoutReplayInfo = buildWorkerEnv(config, job, "task-token", { spotInterruptionWatch: false });
    expect(envWithoutReplayInfo.EXPECTED_SCORE).toBeUndefined();

    const jobWithNullScore = {
      ...job,
      replayInfo: { score: null },
    } as unknown as JobRecord;
    const envWithNullScore = buildWorkerEnv(config, jobWithNullScore, "task-token", { spotInterruptionWatch: false });
    expect(envWithNullScore.EXPECTED_SCORE).toBeUndefined();
  });
});

describe("buildWorkerEnv のデータバケット", () => {
  it("前回の試行のoutputRegionによらず、一次リージョンのバケットを渡す（Issue #472）", () => {
    const retried = { ...job, outputRegion: "eu-north-1" } as unknown as JobRecord;
    for (const target of [job, retried]) {
      const env = buildWorkerEnv(config, target, "task-token", { spotInterruptionWatch: true });
      expect(env.OUTPUT_BUCKET).toBe("out-bucket");
      expect(env.OUTPUT_BUCKET_REGION).toBe("eu-south-2");
      expect(env.TITLE_ASSETS_BUCKET).toBe("title-assets");
      expect(env.TITLE_ASSETS_BUCKET_REGION).toBe("eu-south-2");
      expect(env.CHECKPOINT_BUCKET).toBe("out-bucket");
      expect(env.CHECKPOINT_BUCKET_REGION).toBe("eu-south-2");
    }
  });
});
