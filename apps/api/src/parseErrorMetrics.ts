import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { ParseErrorEventInput, ReplayParseFailureCode } from "@sattori/shared";

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));

/**
 * パースエラーの急増・未知の版番号を運用アラートへ流すためのカスタムメトリクス
 * （Issue #469、`docs/decisions/0092-game-update-detection.md`）。Lambdaの標準出力に
 * Embedded Metric Format(EMF)のJSONを1行書くだけで CloudWatch がメトリクスへ変換する
 * ため、`cloudwatch:PutMetricData`の権限もAPI呼び出しも要らない。アラームは
 * `infra/lib/sattori-stack.ts`の`ReplayParseErrorVisitorsAlarm`・
 * `ReplayUnknownVersionAlarm`、初動は`docs/runbooks/ops-alerts.md`。
 */
export const PARSE_ERROR_METRIC_NAMESPACE = "Sattori";
/**
 * 既知のリプレイ形式なのに読めなかった（`corrupt`/`unknown_version`）訪問者の数。
 * 同じ訪問者の再試行で件数が膨らむ（本番の実績では1人が数分で5〜7回送ってくる）ため、
 * ハッシュ化訪問者ID（日次salt）ごとにUTC日で1回だけ数える。
 */
export const PARSE_ERROR_VISITORS_METRIC = "ReplayParseErrorVisitors";
/** `unknown_version`の発生件数（重複排除しない。1件でも発報する）。 */
export const UNKNOWN_VERSION_METRIC = "ReplayUnknownVersionErrors";

/**
 * ゲームの更新でリプレイ形式が変わったときに出うるコード。`unsupported_game`（録画
 * 非対応タイトル）・`unknown_magic`（リプレイ以外のファイル）・`too_short`は利用者の
 * ファイル選択の誤りで日常的に起きるため数えない。
 */
const SIGNAL_CODES: ReadonlySet<ReplayParseFailureCode> = new Set(["corrupt", "unknown_version"]);

const VISITOR_KEY_PREFIX = "parseErrorVisitor#";
/** 重複排除用レコードのTTL(日)。日次saltと同じく日境界の揺れを吸収するため2日残す。 */
const VISITOR_KEY_TTL_DAYS = 2;

/**
 * その日（UTC）のその訪問者の最初のパースエラーなら true を返す。`SettingsTable`への
 * 条件付き書き込みで判定する（`analyticsSalt.ts`と同じ方式）。訪問者IDが無い場合は
 * 重複排除できないので常に true。
 */
export async function claimFirstParseErrorOfDay(
  settingsTable: string,
  eventDate: string,
  visitorHash: string | null,
): Promise<boolean> {
  if (visitorHash === null) return true;
  const ttl = Math.floor(Date.parse(`${eventDate}T00:00:00Z`) / 1000) + VISITOR_KEY_TTL_DAYS * 24 * 60 * 60;
  try {
    await client.send(
      new PutCommand({
        TableName: settingsTable,
        Item: { settingKey: `${VISITOR_KEY_PREFIX}${eventDate}#${visitorHash}`, ttl },
        ConditionExpression: "attribute_not_exists(settingKey)",
      }),
    );
    return true;
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) return false;
    throw err;
  }
}

/** EMFの1行分のJSONを組み立てる。ディメンションは付けない（メトリクス数を増やさないため）。 */
export function buildEmfLog(
  metrics: Record<string, number>,
  properties: Record<string, unknown>,
  timestamp: number,
): Record<string, unknown> {
  return {
    _aws: {
      Timestamp: timestamp,
      CloudWatchMetrics: [
        {
          Namespace: PARSE_ERROR_METRIC_NAMESPACE,
          Dimensions: [[]],
          Metrics: Object.keys(metrics).map((name) => ({ Name: name, Unit: "Count" })),
        },
      ],
    },
    ...properties,
    ...metrics,
  };
}

/**
 * `parse_error`イベントからメトリクスを出す。出すものが無ければ何もしない。
 * `log`はテストで差し替えるため（既定は`console.log`、Lambdaの標準出力）。
 */
export async function emitParseErrorMetrics(
  settingsTable: string,
  input: ParseErrorEventInput,
  eventDate: string,
  visitorHash: string | null,
  now: Date,
  log: (line: string) => void = console.log,
): Promise<void> {
  if (!SIGNAL_CODES.has(input.errorCode)) return;

  const metrics: Record<string, number> = {};
  if (await claimFirstParseErrorOfDay(settingsTable, eventDate, visitorHash)) {
    metrics[PARSE_ERROR_VISITORS_METRIC] = 1;
  }
  if (input.errorCode === "unknown_version") {
    metrics[UNKNOWN_VERSION_METRIC] = 1;
  }
  if (Object.keys(metrics).length === 0) return;

  log(
    JSON.stringify(
      buildEmfLog(
        metrics,
        {
          event: "replay_parse_error_metric",
          errorCode: input.errorCode,
          magic: input.magic ?? null,
          formatVersion: input.formatVersion ?? null,
        },
        now.getTime(),
      ),
    ),
  );
}
