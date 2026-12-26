import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type _InstanceType,
  CreateFleetCommand,
  type CreateFleetCommandInput,
  CreateLaunchTemplateVersionCommand,
  DescribeSpotPriceHistoryCommand,
  EC2Client,
} from "@aws-sdk/client-ec2";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import type { JobRecord, WorkerHeartbeat } from "@sattori/shared";
import { createJobRecord } from "../../testSupport/jobRecord.js";

const REQUIRED_ENV: Record<string, string> = {
  UPLOAD_BUCKET: "up-bucket",
  OUTPUT_BUCKET: "out-bucket",
  CDN_DOMAIN: "cdn.example.net",
  JOBS_TABLE: "sattori-jobs",
  WORKER_IMAGE: "123456789012.dkr.ecr.ap-northeast-1.amazonaws.com/sattori-worker:latest",
  WORKER_EXPERIMENTAL_REPO: "123456789012.dkr.ecr.ap-northeast-1.amazonaws.com/sattori-worker-experimental",
  TITLE_ASSETS_BUCKET: "title-assets-bucket",
  WORKER_LOG_GROUP: "/sattori/worker",
  WORKER_SUBNET_IDS: "subnet-aaaa,subnet-bbbb",
  WORKER_LAUNCH_TEMPLATE_ID: "lt-xxxx",
  EMAIL_RATE_LIMIT_TABLE: "email-rate-limit",
  SETTINGS_TABLE: "sattori-settings",
  WORKERS_TABLE: "sattori-workers",
  SES_FROM_ADDRESS: "no-reply@sattori.hakatashi.com",
  SES_REPLY_TO_ADDRESS: "reply@example.com",
  SES_CONFIGURATION_SET: "sattori-config-set",
  WEB_BASE_URL: "https://sattori.hakatashi.com",
  ANALYTICS_EVENTS_TABLE: "sattori-analytics-events",
};

const ec2Mock = mockClient(EC2Client);
const ddbMock = mockClient(DynamoDBDocumentClient);

/** まだどの段も使い切っていないth07のジョブ（自宅 → `.2xlarge`帯 → `c7i.4xlarge`）。 */
const job: JobRecord = createJobRecord({
  status: "queued",
  createdAt: "2026-07-17T00:00:00.000Z",
  updatedAt: "2026-07-17T00:00:00.000Z",
  email: null,
  pendingExpiresAt: null,
});

/** 空き十分・対応タイトルありの自宅ワーカー（Issue #49）。 */
function heartbeat(overrides: Partial<WorkerHeartbeat> = {}): WorkerHeartbeat {
  return {
    workerId: "home-1",
    kind: "home",
    lastHeartbeatAt: new Date().toISOString(),
    accepting: true,
    activeJobs: 0,
    maxConcurrency: 4,
    supportedGames: ["th07"],
    ttl: Math.floor(Date.now() / 1000) + 900,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("JOBS_TABLE", REQUIRED_ENV.JOBS_TABLE!);
  for (const [key, value] of Object.entries(REQUIRED_ENV)) {
    vi.stubEnv(key, value);
  }
  ec2Mock.reset();
  ddbMock.reset();
  // 既定では自宅ワーカーは1台も動いていない（＝従来どおりEC2 Fleetを起動する）。
  ddbMock.on(ScanCommand).resolves({ Items: [] });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sfn/launch handler", () => {
  it("ジョブを取得しEC2 Fleetで起動、status・インスタンス情報・launchedAtを更新する", async () => {
    ddbMock.on(GetCommand).resolves({ Item: job });
    ec2Mock
      .on(CreateLaunchTemplateVersionCommand)
      .resolves({ LaunchTemplateVersion: { VersionNumber: 2 } });
    ec2Mock.on(CreateFleetCommand).resolves({
      Instances: [
        {
          InstanceIds: ["i-abc123"],
          InstanceType: "c7i.xlarge",
          AvailabilityZone: "us-east-1a",
        },
      ],
    });
    ec2Mock.on(DescribeSpotPriceHistoryCommand).resolves({
      SpotPriceHistory: [{ SpotPrice: "0.0583" }],
    });
    ddbMock.on(UpdateCommand).resolves({});

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(1);
    const updateCalls = ddbMock.commandCalls(UpdateCommand);
    // 段（Issue #317）＋インスタンス・status・workerKind・launchedAt。
    expect(updateCalls.length).toBe(5);
    const updatedFields = updateCalls.map((call) => call.args[0].input.ExpressionAttributeValues);
    expect(updatedFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ":s": "launching" }),
        expect.objectContaining({
          ":i": "i-abc123",
          ":t": "c7i.xlarge",
          ":az": "us-east-1a",
          ":sp": 0.0583,
        }),
        // launchedAt（コスト推定の課金起点、Issue #60）は未設定のときだけ書き込む。
        expect.objectContaining({ ":nullType": "NULL" }),
        // 誰が実行しているか（Issue #49）。コスト推定がこの値で分岐する。
        expect.objectContaining({ ":w": "ec2" }),
        expect.objectContaining({ ":step": "cpu-fs-2xl:eu-south-2", ":speed": 1, ":mode": "frameSync" }),
      ]),
    );
  });

  it("Spot単価が取得できなくても起動は続行しnullで記録する", async () => {
    ddbMock.on(GetCommand).resolves({ Item: job });
    ec2Mock
      .on(CreateLaunchTemplateVersionCommand)
      .resolves({ LaunchTemplateVersion: { VersionNumber: 2 } });
    ec2Mock.on(CreateFleetCommand).resolves({
      Instances: [{ InstanceIds: ["i-abc123"], InstanceType: "c7i.xlarge", AvailabilityZone: "us-east-1a" }],
    });
    ec2Mock.on(DescribeSpotPriceHistoryCommand).rejects(new Error("throttled"));
    ddbMock.on(UpdateCommand).resolves({});

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    const updatedFields = ddbMock
      .commandCalls(UpdateCommand)
      .map((call) => call.args[0].input.ExpressionAttributeValues);
    expect(updatedFields).toEqual(
      expect.arrayContaining([expect.objectContaining({ ":i": "i-abc123", ":sp": null })]),
    );
  });

  it("ジョブが見つからなければ例外を投げる", async () => {
    ddbMock.on(GetCommand).resolves({ Item: undefined });

    const { handler } = await import("./launch.js");
    await expect(
      handler({ jobId: "missing-job", attempt: 1, taskToken: "token-xyz" }),
    ).rejects.toThrow(/ジョブが見つかりません/);
  });
});

describe("sfn/launch handler（自宅ワーカーへのオファー、Issue #49）", () => {
  /** オファー用UpdateItem（`homeWorkerOfferState`をSETするもの）。 */
  const offerCalls = () =>
    ddbMock
      .commandCalls(UpdateCommand)
      .filter((call) => call.args[0].input.UpdateExpression?.includes("SET homeWorkerOfferState"));

  /** オファー撤回のUpdateItem。 */
  const withdrawCalls = () =>
    ddbMock
      .commandCalls(UpdateCommand)
      .filter((call) => call.args[0].input.UpdateExpression?.startsWith("REMOVE homeWorkerOfferState"));

  it("ハートビートが無ければオファーせず即EC2を起動する（平常時に遅延させない）", async () => {
    ddbMock.on(GetCommand).resolves({ Item: job });
    ddbMock.on(UpdateCommand).resolves({});
    ec2Mock
      .on(CreateLaunchTemplateVersionCommand)
      .resolves({ LaunchTemplateVersion: { VersionNumber: 2 } });
    ec2Mock.on(CreateFleetCommand).resolves({
      Instances: [{ InstanceIds: ["i-abc123"], InstanceType: "c7i.xlarge", AvailabilityZone: "eu-south-2a" }],
    });
    ec2Mock.on(DescribeSpotPriceHistoryCommand).resolves({ SpotPriceHistory: [] });

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    expect(offerCalls()).toHaveLength(0);
    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(1);
  });

  it("claimされたらEC2を起動しない（taskTokenはデーモンが持つ）", async () => {
    ddbMock.on(ScanCommand).resolves({ Items: [heartbeat()] });
    // 1回目=Launch冒頭のジョブ取得、2回目以降=claim確認。すぐclaimされた状況にする。
    ddbMock
      .on(GetCommand)
      .resolvesOnce({ Item: job })
      .resolves({ Item: { assignedWorkerId: "home-1" } });
    ddbMock.on(UpdateCommand).resolves({});

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(0);
    // オファーにはワーカーコンテナの環境変数一式（taskToken含む）を添える。
    const env = offerCalls()[0]?.args[0].input.ExpressionAttributeValues?.[":env"];
    expect(env).toMatchObject({ JOB_ID: "job-1", GAME: "th07", TASK_TOKEN: "token-xyz" });
    // statusの更新はデーモンがclaimと同じ条件付き更新で行うため、ここでは書かない
    // （後追いで書くと、先に走り出したコンテナのrecordingを上書きしうる）。
    const statusValues = ddbMock
      .commandCalls(UpdateCommand)
      .map((call) => call.args[0].input.ExpressionAttributeValues?.[":s"]);
    expect(statusValues).not.toContain("launching");
  });

  it("時間内にclaimされなければオファーを撤回してEC2へフォールバックする", async () => {
    ddbMock.on(ScanCommand).resolves({ Items: [heartbeat()] });
    ddbMock.on(GetCommand).resolvesOnce({ Item: job }).resolves({ Item: {} });
    ddbMock.on(UpdateCommand).resolves({});
    ec2Mock
      .on(CreateLaunchTemplateVersionCommand)
      .resolves({ LaunchTemplateVersion: { VersionNumber: 2 } });
    ec2Mock.on(CreateFleetCommand).resolves({
      Instances: [{ InstanceIds: ["i-abc123"], InstanceType: "c7i.xlarge", AvailabilityZone: "eu-south-2a" }],
    });
    ec2Mock.on(DescribeSpotPriceHistoryCommand).resolves({ SpotPriceHistory: [] });

    const { handler } = await import("./launch.js");
    // 実時間で待たないよう、オファー期限を即座に過ぎた状態にする。
    vi.useFakeTimers();
    try {
      const promise = handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });
      await vi.advanceTimersByTimeAsync(60_000);
      await promise;
    } finally {
      vi.useRealTimers();
    }

    expect(withdrawCalls()).toHaveLength(1);
    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(1);
  });

  it("撤回の直前にclaimされていたらEC2を起動しない（二重録画の防止）", async () => {
    ddbMock.on(ScanCommand).resolves({ Items: [heartbeat()] });
    ddbMock.on(GetCommand).resolvesOnce({ Item: job }).resolves({ Item: {} });
    ddbMock.on(UpdateCommand).resolves({});
    // 撤回だけが条件チェックで失敗する＝待機中にclaimされていた。
    ddbMock
      .on(UpdateCommand, { ConditionExpression: "attribute_not_exists(assignedWorkerId)" })
      .callsFake((input: { UpdateExpression?: string }) => {
        if (input.UpdateExpression?.startsWith("REMOVE")) {
          throw new ConditionalCheckFailedException({ message: "claimed", $metadata: {} });
        }
        return {};
      });

    const { handler } = await import("./launch.js");
    vi.useFakeTimers();
    try {
      const promise = handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });
      await vi.advanceTimersByTimeAsync(60_000);
      await promise;
    } finally {
      vi.useRealTimers();
    }

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(0);
  });

  it("オファーが書けず、レコードのtaskTokenが今回のものならEC2を起動しない", async () => {
    // Launchの再入で、今回のトークンを持つデーモンが既に走っている状況。
    ddbMock.on(ScanCommand).resolves({ Items: [heartbeat()] });
    ddbMock
      .on(GetCommand)
      .resolvesOnce({ Item: job })
      .resolves({
        Item: { assignedWorkerId: "home-1", homeWorkerEnv: { TASK_TOKEN: "token-xyz" } },
      });
    ddbMock.on(UpdateCommand).resolves({});
    ddbMock
      .on(UpdateCommand, { ConditionExpression: "attribute_not_exists(assignedWorkerId)" })
      .rejects(new ConditionalCheckFailedException({ message: "claimed", $metadata: {} }));

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 2, taskToken: "token-xyz" });

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(0);
  });

  it("オファーが書けず、残っていたのが前の試行の割り当てなら解除してEC2を起動する", async () => {
    // `HandleFailure` の割り当て解除が一時障害で失敗すると、陳腐化した
    // `assignedWorkerId` が残る。これをclaim済みと誤読すると、今回のtaskTokenを
    // 誰も持たないまま15分のタイムアウトを待つ（リトライ1周が丸ごと無駄になる）。
    ddbMock.on(ScanCommand).resolves({ Items: [heartbeat()] });
    ddbMock
      .on(GetCommand)
      .resolvesOnce({ Item: job })
      .resolves({
        // 前の試行のトークンが残っている（今回のトークンは誰も持っていない）。
        Item: { assignedWorkerId: "home-1", homeWorkerEnv: { TASK_TOKEN: "token-old" } },
      });
    ddbMock.on(UpdateCommand).resolves({});
    // オファーの書き込み（未claimを条件にする更新）だけが条件チェックで失敗する。
    ddbMock
      .on(UpdateCommand, { ConditionExpression: "attribute_not_exists(assignedWorkerId)" })
      .rejects(new ConditionalCheckFailedException({ message: "stale", $metadata: {} }));
    ec2Mock
      .on(CreateLaunchTemplateVersionCommand)
      .resolves({ LaunchTemplateVersion: { VersionNumber: 2 } });
    ec2Mock.on(CreateFleetCommand).resolves({
      Instances: [{ InstanceIds: ["i-abc123"], InstanceType: "c7i.xlarge", AvailabilityZone: "eu-south-2a" }],
    });
    ec2Mock.on(DescribeSpotPriceHistoryCommand).resolves({ SpotPriceHistory: [] });

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 2, taskToken: "token-xyz" });

    // 陳腐化した割り当てを解除してからEC2へフォールバックする（解除は走っている
    // 古いコンテナを止める手段も兼ねる）。
    const releaseCalls = ddbMock
      .commandCalls(UpdateCommand)
      .filter((call) => call.args[0].input.UpdateExpression?.includes("REMOVE assignedWorkerId"));
    expect(releaseCalls).toHaveLength(1);
    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(1);
  });

  it("ハートビートの読み取りに失敗してもEC2起動へフォールバックする", async () => {
    ddbMock.on(ScanCommand).rejects(new Error("throttled"));
    ddbMock.on(GetCommand).resolves({ Item: job });
    ddbMock.on(UpdateCommand).resolves({});
    ec2Mock
      .on(CreateLaunchTemplateVersionCommand)
      .resolves({ LaunchTemplateVersion: { VersionNumber: 2 } });
    ec2Mock.on(CreateFleetCommand).resolves({
      Instances: [{ InstanceIds: ["i-abc123"], InstanceType: "c7i.xlarge", AvailabilityZone: "eu-south-2a" }],
    });
    ec2Mock.on(DescribeSpotPriceHistoryCommand).resolves({ SpotPriceHistory: [] });

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    expect(offerCalls()).toHaveLength(0);
    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(1);
  });
});

describe("sfn/launch handler（録画の段、Issue #315・#317・#387）", () => {
  /** 実際のCreateFleetと同じく、失敗した組み合わせごとに1件返す。 */
  function capacityFailure(input: CreateFleetCommandInput) {
    return {
      Instances: [],
      Errors: (input.LaunchTemplateConfigs?.[0]?.Overrides ?? []).map((override) => ({
        ErrorCode: "UnfulfillableCapacity",
        ErrorMessage: "no capacity",
        LaunchTemplateAndOverrides: { Overrides: override },
      })),
    };
  }

  function mockJobStore(initial: JobRecord): void {
    ddbMock.on(GetCommand).resolves({ Item: initial });
    ddbMock.on(UpdateCommand).resolves({});
    ec2Mock
      .on(CreateLaunchTemplateVersionCommand)
      .resolves({ LaunchTemplateVersion: { VersionNumber: 2 } });
    ec2Mock.on(DescribeSpotPriceHistoryCommand).resolves({ SpotPriceHistory: [] });
  }

  function mockFleetSuccess(instanceType: _InstanceType) {
    return { Instances: [{ InstanceIds: ["i-cpu"], InstanceType: instanceType, AvailabilityZone: "a" }] };
  }

  function updateCalls(expression: string) {
    return ddbMock
      .commandCalls(UpdateCommand)
      .filter((call) => String(call.args[0].input.UpdateExpression).includes(expression));
  }

  /** `setRecordingStep()`で書いた段・速度・録画方式（書いた順）。 */
  function enteredSteps(): Array<[unknown, unknown, unknown]> {
    return updateCalls("recordingStepId").map((call) => [
      call.args[0].input.ExpressionAttributeValues?.[":step"],
      call.args[0].input.ExpressionAttributeValues?.[":speed"],
      call.args[0].input.ExpressionAttributeValues?.[":mode"],
    ]);
  }

  /** `capacityExhaustedTargets`へ書いた値（書いた順）。 */
  function exhaustedWrites(): unknown[] {
    return updateCalls("capacityExhaustedTargets").map(
      (call) => call.args[0].input.ExpressionAttributeValues?.[":targets"],
    );
  }

  function statusValues() {
    return ddbMock
      .commandCalls(UpdateCommand)
      .map((call) => call.args[0].input.ExpressionAttributeValues)
      .filter((values) => values?.[":s"] !== undefined);
  }

  function userDataOf(index: number): string {
    return Buffer.from(
      String(
        ec2Mock.commandCalls(CreateLaunchTemplateVersionCommand)[index]?.args[0].input.LaunchTemplateData
          ?.UserData,
      ),
      "base64",
    ).toString();
  }

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("最初のEC2の段はframeSyncで起動する（CAPTURE_MODE=frame_sync、FPS_LIMIT_TARGET_HZは無し）", async () => {
    mockJobStore(job);
    ec2Mock.on(CreateFleetCommand).resolves(mockFleetSuccess("c7i.2xlarge"));

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    // 自宅ワーカーがいなければ自宅の段は書かない。
    expect(enteredSteps()).toEqual([["cpu-fs-2xl:eu-south-2", 1, "frameSync"]]);
    expect(userDataOf(0)).toContain("-e CAPTURE_MODE='frame_sync'");
    expect(userDataOf(0)).not.toContain("FPS_LIMIT_TARGET_HZ");
    expect(userDataOf(0)).not.toContain("GPU_WORKER");
  });

  it("段を使い切ったら記録し、同じ呼び出しの中で次の段へ進む", async () => {
    mockJobStore(job);
    ec2Mock
      .on(CreateFleetCommand)
      .callsFakeOnce(capacityFailure)
      .resolves(mockFleetSuccess("c7i.4xlarge"));

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(2);
    expect(exhaustedWrites()).toEqual([["cpu-fs-2xl:eu-south-2"]]);
    expect(enteredSteps()).toEqual([
      ["cpu-fs-2xl:eu-south-2", 1, "frameSync"],
      ["cpu-fs-4xl:eu-south-2", 1, "frameSync"],
    ]);
    expect(statusValues()).toEqual([expect.objectContaining({ ":s": "launching" })]);
  });

  it("自宅の段もframeSyncとして、CAPTURE_MODE付きの環境変数でオファーする", async () => {
    mockJobStore(job);
    ddbMock.on(ScanCommand).resolves({ Items: [heartbeat()] });
    // オファーの書き込みと同時にclaimされた状態を返す。
    ddbMock
      .on(GetCommand)
      .callsFake(async (input) =>
        input.ProjectionExpression ? { Item: { assignedWorkerId: "home-1" } } : { Item: job },
      );

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(0);
    expect(enteredSteps()).toEqual([["home", 1, "frameSync"]]);
    const env = updateCalls("SET homeWorkerOfferState")[0]?.args[0].input.ExpressionAttributeValues?.[":env"];
    expect(env).toMatchObject({ CAPTURE_MODE: "frame_sync" });
    expect(env).not.toHaveProperty("FPS_LIMIT_TARGET_HZ");
    expect(env).not.toHaveProperty("GPU_WORKER");
  });

  it("全段が容量不足ならcapacity_exhaustedで直ちに失敗させ、例外を投げる", async () => {
    mockJobStore(job);
    ec2Mock.on(CreateFleetCommand).callsFake(capacityFailure);

    const { handler } = await import("./launch.js");
    const { FleetLaunchError } = await import("../../ec2.js");
    const err = await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(FleetLaunchError);
    expect((err as InstanceType<typeof FleetLaunchError>).capacityExhausted).toBe(true);
    expect(
      ec2Mock
        .commandCalls(CreateFleetCommand)
        .map((call) => call.args[0].input.LaunchTemplateConfigs?.[0]?.Overrides?.[0]?.InstanceType),
    ).toEqual(["c7i.2xlarge", "c7i.4xlarge"]);
    expect(statusValues()).toEqual([
      expect.objectContaining({ ":s": "failed", ":ec": "capacity_exhausted", ":done": "done" }),
    ]);
  });

  it("全段が前の試行で記録済みなら1回もCreateFleetせずに失敗させる", async () => {
    mockJobStore({
      ...job,
      capacityExhaustedTargets: ["home", "cpu-fs-2xl:eu-south-2", "cpu-fs-4xl:eu-south-2"],
    });

    const { handler } = await import("./launch.js");
    await expect(handler({ jobId: "job-1", attempt: 3, taskToken: "token-xyz" })).rejects.toThrow(/使い切りました/);

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(0);
    expect(statusValues()).toEqual([expect.objectContaining({ ":ec": "capacity_exhausted" })]);
  });

  it("廃止したGPUの段を指定した過去の実験ジョブは、起動せずcapacity_exhaustedで失敗させる（Issue #500）", async () => {
    mockJobStore({
      ...job,
      experiment: {
        step: {
          id: "experiment:gpu:eu-south-2",
          kind: "ec2",
          platform: "gpu",
          region: "eu-south-2",
          instanceTypes: ["g6f.2xlarge"],
          captureMode: "realtime",
          speed: 2,
        },
      },
    });

    const { handler } = await import("./launch.js");
    await expect(handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" })).rejects.toThrow(/使い切りました/);

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(0);
    expect(ec2Mock.commandCalls(CreateLaunchTemplateVersionCommand)).toHaveLength(0);
    expect(enteredSteps()).toEqual([]);
    expect(statusValues()).toEqual([
      expect.objectContaining({ ":s": "failed", ":ec": "capacity_exhausted" }),
    ]);
  });

  it("一部のサブネットがクォータ超過なら次の段へ進むが記録しない。全段が失敗してもリトライに回す", async () => {
    mockJobStore(job);
    ec2Mock.on(CreateFleetCommand).resolves({
      Instances: [],
      Errors: [
        { ErrorCode: "UnfulfillableCapacity", ErrorMessage: "nope" },
        { ErrorCode: "MaxSpotInstanceCountExceeded", ErrorMessage: "nope" },
      ],
    });

    const { handler } = await import("./launch.js");
    await expect(handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" })).rejects.toThrow(
      /UnfulfillableCapacity/,
    );

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(2);
    expect(exhaustedWrites()).toEqual([]);
    expect(statusValues()).toEqual([]);
  });

  it("次の段がクォータ超過なら再試行に回し、前の段のエラーもメッセージへ残す", async () => {
    mockJobStore(job);
    ec2Mock
      .on(CreateFleetCommand)
      .callsFakeOnce(capacityFailure)
      .resolves({ Instances: [], Errors: [{ ErrorCode: "VcpuLimitExceeded", ErrorMessage: "quota" }] });

    const { handler } = await import("./launch.js");
    const err = await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" }).catch((e: unknown) => e);

    expect((err as Error).message).toContain("UnfulfillableCapacity");
    expect((err as Error).message).toContain("VcpuLimitExceeded");
    expect(statusValues()).toEqual([]);
  });

  it("前の試行でワーカーがfailedを書いたジョブ（リトライ中）も段を書ける", async () => {
    mockJobStore({ ...job, status: "failed", errorCode: "recording_failed" });
    ec2Mock.on(CreateFleetCommand).resolves(mockFleetSuccess("c7i.2xlarge"));

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 2, taskToken: "token-xyz" });

    const step = updateCalls("recordingStepId")[0];
    // ワーカーが書く`failed`はリトライの対象なので、`failed`では弾かない。
    expect(step?.args[0].input.ConditionExpression).toContain("#s <> :done");
    expect(step?.args[0].input.ConditionExpression).toContain("attribute_not_exists(stopRequestedAt)");
    expect(statusValues()).toEqual([expect.objectContaining({ ":s": "launching" })]);
  });

  it("段が条件付き更新で弾かれたら（緊急停止）起動せず、ジョブを失敗させずHandleFailureへ委ねる", async () => {
    mockJobStore(job);
    ddbMock
      .on(UpdateCommand, { ExpressionAttributeValues: { ":step": "cpu-fs-2xl:eu-south-2" } }, false)
      .rejects(new ConditionalCheckFailedException({ message: "conditional", $metadata: {} }));

    const { handler } = await import("./launch.js");
    await expect(handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" })).rejects.toThrow(/停止済み/);

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(0);
    expect(statusValues()).toEqual([]);
  });

  it("容量不足の記録に失敗しても次の段へ進む", async () => {
    mockJobStore(job);
    ec2Mock
      .on(CreateFleetCommand)
      .callsFakeOnce(capacityFailure)
      .resolves(mockFleetSuccess("c7i.4xlarge"));
    ddbMock
      .on(UpdateCommand, { UpdateExpression: "SET capacityExhaustedTargets = :targets, updatedAt = :u" }, false)
      .rejects(new Error("throttled"));

    const { handler } = await import("./launch.js");
    await handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" });

    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(2);
  });

  it("推定尺がmaxEstimatedDurationSecondsを超えるジョブはその段を飛ばして記録し、理由をログに残す", async () => {
    // th15は自宅 → `c7i.4xlarge` → `.2xlarge`帯（55分まで）。4xlargeを使い切っても2xlargeは試さない。
    mockJobStore({ ...job, game: "th15", estimatedDurationSeconds: 56 * 60 });
    ec2Mock.on(CreateFleetCommand).callsFake(capacityFailure);

    const { handler } = await import("./launch.js");
    await expect(handler({ jobId: "job-1", attempt: 1, taskToken: "token-xyz" })).rejects.toThrow(
      /UnfulfillableCapacity/,
    );

    expect(enteredSteps()).toEqual([["cpu-fs-4xl:eu-south-2", 1, "frameSync"]]);
    expect(ec2Mock.commandCalls(CreateFleetCommand)).toHaveLength(1);
    expect(exhaustedWrites().at(-1)).toEqual(["cpu-fs-2xl:eu-south-2", "cpu-fs-4xl:eu-south-2"]);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('"reason":"estimated_duration_exceeds_step_limit"'),
    );
  });
});
