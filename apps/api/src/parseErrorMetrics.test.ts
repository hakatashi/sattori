import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import {
  PARSE_ERROR_VISITORS_METRIC,
  UNKNOWN_VERSION_METRIC,
  claimFirstParseErrorOfDay,
  emitParseErrorMetrics,
} from "./parseErrorMetrics.js";

const ddbMock = mockClient(DynamoDBDocumentClient);
const NOW = new Date("2026-12-11T22:40:00Z");

function conditionalFailure(): ConditionalCheckFailedException {
  return new ConditionalCheckFailedException({ message: "exists", $metadata: {} });
}

async function emitted(
  input: Parameters<typeof emitParseErrorMetrics>[1],
  visitorHash: string | null = "visitor",
): Promise<Record<string, unknown>[]> {
  const lines: string[] = [];
  await emitParseErrorMetrics("settings", input, "2026-12-11", visitorHash, NOW, (line) => lines.push(line));
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("claimFirstParseErrorOfDay", () => {
  beforeEach(() => ddbMock.reset());

  it("その日の最初の1回だけ true（条件付き書き込み）", async () => {
    ddbMock.on(PutCommand).resolvesOnce({}).rejects(conditionalFailure());
    expect(await claimFirstParseErrorOfDay("settings", "2026-12-11", "abc")).toBe(true);
    expect(await claimFirstParseErrorOfDay("settings", "2026-12-11", "abc")).toBe(false);
    expect(ddbMock.commandCalls(PutCommand)[0]?.args[0].input).toMatchObject({
      TableName: "settings",
      Item: { settingKey: "parseErrorVisitor#2026-12-11#abc" },
      ConditionExpression: "attribute_not_exists(settingKey)",
    });
  });

  it("訪問者IDが無ければ書き込まずに true", async () => {
    expect(await claimFirstParseErrorOfDay("settings", "2026-12-11", null)).toBe(true);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });
});

describe("emitParseErrorMetrics", () => {
  beforeEach(() => ddbMock.reset());

  it("corrupt は訪問者メトリクスだけをEMFで出す", async () => {
    ddbMock.on(PutCommand).resolves({});
    const [log, ...rest] = await emitted({ type: "parse_error", errorCode: "corrupt", game: null, magic: "T6RP" });
    expect(rest).toHaveLength(0);
    expect(log).toMatchObject({
      _aws: {
        Timestamp: NOW.getTime(),
        CloudWatchMetrics: [
          { Namespace: "Sattori", Dimensions: [[]], Metrics: [{ Name: PARSE_ERROR_VISITORS_METRIC, Unit: "Count" }] },
        ],
      },
      [PARSE_ERROR_VISITORS_METRIC]: 1,
      errorCode: "corrupt",
      magic: "T6RP",
      formatVersion: null,
    });
    expect(log).not.toHaveProperty(UNKNOWN_VERSION_METRIC);
  });

  it("unknown_version は同じ訪問者の2回目でも件数メトリクスを出す", async () => {
    ddbMock.on(PutCommand).rejects(conditionalFailure());
    const [log] = await emitted({
      type: "parse_error",
      errorCode: "unknown_version",
      game: null,
      magic: "T6RP",
      formatVersion: 0x0201,
    });
    expect(log).toMatchObject({ [UNKNOWN_VERSION_METRIC]: 1, formatVersion: 0x0201 });
    expect(log).not.toHaveProperty(PARSE_ERROR_VISITORS_METRIC);
  });

  it("同じ訪問者の2回目の corrupt は何も出さない", async () => {
    ddbMock.on(PutCommand).rejects(conditionalFailure());
    expect(await emitted({ type: "parse_error", errorCode: "corrupt", game: null })).toEqual([]);
  });

  it.each(["unsupported_game", "unknown_magic", "too_short"] as const)("%s は数えない", async (errorCode) => {
    expect(await emitted({ type: "parse_error", errorCode, game: null })).toEqual([]);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });
});
