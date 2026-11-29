import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import { mockClient } from "aws-sdk-client-mock";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import type { JobRecord } from "@sattori/shared";
import { createJobRecord } from "../../testSupport/jobRecord.js";

const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../packages/replay-parser/test-fixtures",
);
const TH07_FIXTURE = path.join(FIXTURES_DIR, "th07/th7_07.rpy");
const TH143_FIXTURE = path.join(FIXTURES_DIR, "th143/th143_01.rpy");

const REQUIRED_ENV: Record<string, string> = {
  UPLOAD_BUCKET: "up-bucket",
  OUTPUT_BUCKET: "out-bucket",
  CDN_DOMAIN: "cdn.example.net",
  JOBS_TABLE: "sattori-jobs",
  WORKER_IMAGE: "123456789012.dkr.ecr.us-east-1.amazonaws.com/sattori-worker:latest",
  WORKER_GPU_IMAGE: "123456789012.dkr.ecr.us-east-1.amazonaws.com/sattori-worker-gpu:latest",
  WORKER_EXPERIMENTAL_REPO: "123456789012.dkr.ecr.ap-northeast-1.amazonaws.com/sattori-worker-experimental",
  WORKER_EXPERIMENTAL_GPU_REPO: "123456789012.dkr.ecr.ap-northeast-1.amazonaws.com/sattori-worker-experimental-gpu",
  TITLE_ASSETS_BUCKET: "title-assets-bucket",
  WORKER_LOG_GROUP: "/sattori/worker",
  WORKER_SUBNET_IDS: "subnet-xxxx,subnet-yyyy",
  WORKER_LAUNCH_TEMPLATE_ID: "lt-xxxx",
  GPU_WORKER_LAUNCH_TEMPLATE_ID: "lt-gpu-xxxx",
  EMAIL_RATE_LIMIT_TABLE: "email-rate-limit",
  SETTINGS_TABLE: "sattori-settings",
  WORKERS_TABLE: "sattori-workers",
  SES_FROM_ADDRESS: "no-reply@sattori.hakatashi.com",
  SES_REPLY_TO_ADDRESS: "reply@example.com",
  SES_CONFIGURATION_SET: "sattori-config-set",
  WEB_BASE_URL: "https://sattori.hakatashi.com",
  ANALYTICS_EVENTS_TABLE: "sattori-analytics-events",
  GPU_SLOTS_TABLE: "sattori-gpu-slots",
  STATE_MACHINE_ARN: "arn:aws:states:us-east-1:123456789012:stateMachine:RecordingStateMachine",
};

const ddbMock = mockClient(DynamoDBDocumentClient);
const s3Mock = mockClient(S3Client);
const sfnMock = mockClient(SFNClient);

const REPLAY_KEY = "replays/11111111-1111-1111-1111-111111111111.rpy";

function baseStep() {
  return {
    kind: "ec2" as const,
    platform: "cpu" as const,
    region: "us-east-1",
    instanceTypes: ["c7i.2xlarge"],
    captureMode: "frameSync" as const,
  };
}

function makeEvent(body: unknown): APIGatewayProxyEventV2 {
  return { body: JSON.stringify(body), isBase64Encoded: false } as APIGatewayProxyEventV2;
}

function parseBody(res: APIGatewayProxyStructuredResultV2): Record<string, unknown> {
  return JSON.parse(res.body ?? "{}") as Record<string, unknown>;
}

function mockUploadedReplay(data: Uint8Array) {
  s3Mock.on(HeadObjectCommand).resolves({ ContentLength: data.byteLength });
  s3Mock.on(GetObjectCommand).resolves({
    Body: { transformToByteArray: async () => data } as never,
  });
}

async function invoke(body: unknown): Promise<APIGatewayProxyStructuredResultV2> {
  const { handler } = await import("./createExperiment.js");
  return (await handler(makeEvent(body), {} as never, () => {})) as APIGatewayProxyStructuredResultV2;
}

describe("POST /admin/experiments", () => {
  beforeEach(() => {
    vi.resetModules();
    ddbMock.reset();
    s3Mock.reset();
    sfnMock.reset();
    for (const [key, value] of Object.entries(REQUIRED_ENV)) {
      vi.stubEnv(key, value);
    }
    vi.stubEnv("AWS_ACCESS_KEY_ID", "dummy");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "dummy");
    vi.stubEnv("AWS_REGION", "us-east-1");
    ddbMock.on(PutCommand).resolves({});
    sfnMock.on(StartExecutionCommand).resolves({});
  });

  it("allowUnsupportedGame: true なら未対応タイトル（th143）のリプレイを受け付け、experimentに記録して起動する（Issue #431）", async () => {
    mockUploadedReplay(new Uint8Array(await readFile(TH143_FIXTURE)));

    const res = await invoke({
      replayKey: REPLAY_KEY,
      game: "th143",
      allowUnsupportedGame: true,
      workerImageTag: "exp-th143-1",
      step: baseStep(),
    });

    expect(res.statusCode).toBe(200);
    expect(parseBody(res)).toMatchObject({
      status: "queued",
      stepId: "experiment:cpu:us-east-1",
    });

    const putCalls = ddbMock.commandCalls(PutCommand);
    expect(putCalls).toHaveLength(1);
    const saved = putCalls[0]!.args[0].input.Item as JobRecord;
    expect(saved.game).toBe("th143");
    expect(saved.email).toBeNull();
    expect(saved.experiment).toMatchObject({
      workerImageTag: "exp-th143-1",
      allowUnsupportedGame: true,
    });
    expect(sfnMock.commandCalls(StartExecutionCommand)).toHaveLength(1);
  });

  it("allowUnsupportedGame 無しでは未対応タイトルを 400 で弾く", async () => {
    const res = await invoke({
      replayKey: REPLAY_KEY,
      game: "th143",
      step: baseStep(),
    });

    expect(res.statusCode).toBe(400);
    expect(parseBody(res)).toMatchObject({ code: "invalid_request" });
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it("allowUnsupportedGame: true でも game と実際のリプレイが食い違えば 400 game_mismatch で弾く", async () => {
    mockUploadedReplay(new Uint8Array(await readFile(TH07_FIXTURE)));

    const res = await invoke({
      replayKey: REPLAY_KEY,
      game: "th143",
      allowUnsupportedGame: true,
      step: baseStep(),
    });

    expect(res.statusCode).toBe(400);
    expect(parseBody(res)).toMatchObject({ code: "game_mismatch" });
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it("sourceJobId が未対応タイトルのジョブなら allowUnsupportedGame: true が必要", async () => {
    const unsupportedSource = createJobRecord({
      jobId: "exp-th143",
      game: "th143",
      replayKey: REPLAY_KEY,
      email: null,
      experiment: {
        step: {
          id: "experiment:cpu:us-east-1",
          kind: "ec2",
          platform: "cpu",
          region: "us-east-1",
          instanceTypes: ["c7i.2xlarge"],
          captureMode: "frameSync",
          speed: 1,
        },
        allowUnsupportedGame: true,
      },
    });
    ddbMock.on(GetCommand).resolves({ Item: unsupportedSource });
    s3Mock.on(HeadObjectCommand).resolves({});

    const rejected = await invoke({
      sourceJobId: "exp-th143",
      step: baseStep(),
    });
    expect(rejected.statusCode).toBe(400);
    expect(parseBody(rejected)).toMatchObject({ code: "unsupported_game" });

    const accepted = await invoke({
      sourceJobId: "exp-th143",
      allowUnsupportedGame: true,
      step: baseStep(),
    });
    expect(accepted.statusCode).toBe(200);
    const saved = ddbMock.commandCalls(PutCommand)[0]!.args[0].input.Item as JobRecord;
    expect(saved.game).toBe("th143");
    expect(saved.experiment?.allowUnsupportedGame).toBe(true);
  });
});
