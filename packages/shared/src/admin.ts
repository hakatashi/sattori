import type { CostBreakdown, CostGranularity } from "./cost.js";
import type { JobRecord, JobStatus } from "./job.js";
import type { RedactedWorkerEnvironment } from "./worker.js";

/**
 * 管理画面（`/admin`、Issue #51）向けのAPI契約。`api.ts` の契約は「ユーザー向け」で
 * `GetJobResponse` が email/instanceId 等の内部データを意図的に除外しているのに対し、
 * こちらは正反対の方針（`JobRecord` をほぼそのまま返す）を取るため、あえて別ファイルに
 * 分離している。管理APIは Lambda Authorizer（共有トークン）の配下にしか存在しないため、
 * 内部データを含めても問題ない前提。
 */

/** GET /admin/jobs の既定・上限件数。 */
export const ADMIN_JOB_LIST_DEFAULT_LIMIT = 20;
export const ADMIN_JOB_LIST_MAX_LIMIT = 100;

/**
 * GET /admin/jobs の1行分。`JobRecord` から `Pick` することで、`JobRecord` に
 * フィールドが増えた際の更新漏れ（型エラーとして検知されない古いサマリ）を防ぐ。
 * 一覧表示に不要な `replayKey`・`pendingExpiresAt`・`language` 等は含めない。
 */
export type AdminJobSummary = Pick<
  JobRecord,
  | "jobId"
  | "game"
  | "status"
  | "createdAt"
  | "updatedAt"
  | "email"
  | "error"
  | "workerKind"
  | "instanceType"
  | "availabilityZone"
  | "progress"
  | "replayInfo"
  | "experiment"
  | "desyncDetected"
>;

/** GET /admin/jobs のレスポンス。 */
export interface AdminJobListResponse {
  items: AdminJobSummary[];
  /**
   * 次ページ取得用の不透明カーソル（`GET /admin/jobs?cursor=...`にそのまま渡す）。
   * これ以上ページが無ければ null。中身の形式はクライアントが解釈すべきではない。
   */
  nextCursor: string | null;
}

/**
 * 管理画面のダウンロード導線。ユーザー向け`GetJobResponse`と異なり、
 * `status`が`done`でなくても実体（S3オブジェクト）があればURLを返す
 * （運用調査で`converting`中の生動画チェックポイントを取得したい場合があるため）。
 */
export interface AdminJobDownloads {
  /** アップロード済み.rpyへのS3署名付きGET URL（未アップロード/削除済みなら null）。 */
  replayUrl: string | null;
  /** 録画そのままの解像度の動画（CloudFront配信、未生成なら null）。 */
  videoUrl: string | null;
  /** 720pアップスケール版動画（CloudFront配信、未生成なら null）。 */
  video720pUrl: string | null;
  /** 録画中の進捗プレビュー画像（CloudFront配信、未取得なら null）。 */
  previewImageUrl: string | null;
  /**
   * 720p変換中のffmpeg生ログ（S3署名付きGET URL、Issue #58フォローアップ）。
   * CloudWatch Logsへ全行流すとノイズになるため退避したテキストファイルで、
   * ライフサイクルルールにより3日で自動削除される（未取得/削除済みなら null）。
   */
  ffmpegLogUrl: string | null;
}

/**
 * 管理APIが返すジョブレコード。`JobRecord`をほぼそのまま返す（email・instanceId等の
 * 内部データを含む）。要件が「ジョブの詳細を全て確認できること」であり、ホワイトリスト
 * 方式だと`JobRecord`拡張のたびに更新漏れが生じるため、あえて絞り込まない。
 *
 * **唯一の例外が`homeWorkerEnv`**（Issue #49）。これは生きた Step Functions の
 * `TASK_TOKEN`——実行を任意に成功/失敗させられるベアラ——を含むため、
 * `RedactedWorkerEnvironment` に狭めてある。`JobRecord` をそのまま代入すると
 * **型エラーになる**ので、`apps/api/src/workerEnv.ts` の `toAdminJobRecord()` を
 * 通し忘れることはできない（この不変条件を散文でしか書いていなかった結果、
 * トークンがレスポンスへ露出していた）。
 */
export type AdminJobRecord = Omit<JobRecord, "homeWorkerEnv"> & {
  homeWorkerEnv?: RedactedWorkerEnvironment;
};

/** GET /admin/jobs/{jobId} のレスポンス。 */
export interface AdminJobDetailResponse {
  job: AdminJobRecord;
  downloads: AdminJobDownloads;
}

/**
 * Step Functions の実行履歴イベント1件。生の `HistoryEvent` は `*EventDetails` が
 * 40種類以上あり型も巨大なため、非nullだった詳細1つを抜き出して詰め替える。
 */
export interface AdminExecutionEvent {
  id: number;
  previousEventId: number | null;
  /** 例 "TaskStateEntered"、"ExecutionFailed" 等（`HistoryEventType`）。 */
  type: string;
  /** ISO 8601。取得できなければ null。 */
  timestamp: string | null;
  /** 非nullだった `*EventDetails` の中身をそのまま。無ければ null。 */
  details: Record<string, unknown> | null;
}

/** GET /admin/jobs/{jobId}/execution のレスポンス。 */
export interface AdminExecutionResponse {
  /**
   * ジョブに対応するStep Functions実行の概要。実行がまだ存在しない
   * （statusがpendingのまま起動していない）、または実行履歴の保持期間
   * （Standardは90日）を過ぎている場合は null（404にはしない。ジョブ自体は存在する）。
   */
  execution: {
    executionArn: string;
    /** RUNNING | SUCCEEDED | FAILED | TIMED_OUT | ABORTED など。 */
    status: string;
    startDate: string | null;
    stopDate: string | null;
    input: string | null;
    output: string | null;
    error: string | null;
    cause: string | null;
  } | null;
  /** 新しい順、最大100件。 */
  events: AdminExecutionEvent[];
  /** 履歴の続きを取得するためのトークン（将来のページング拡張用、現状フロントは未使用）。 */
  eventsNextToken: string | null;
}

/** CloudWatch Logsのログイベント1件（`GET /admin/jobs/{jobId}/logs`）。 */
export interface AdminLogEvent {
  /** epoch ミリ秒。取得できなければ null。 */
  timestamp: number | null;
  message: string;
}

/** GET /admin/jobs/{jobId}/logs のレスポンス（Issue #58）。 */
export interface AdminLogsResponse {
  /**
   * falseの場合、ロググループ`/sattori/worker`に`jobId`名のログストリームが
   * 存在しない（コンテナが一度も起動できずUserData段階で失敗した可能性が高い。
   * AGENTS.md参照）。この場合`events`は常に空。
   */
  logStreamFound: boolean;
  /** 古い順。Step Functionsのリトライを跨いで同一ストリームに追記されるため、複数回の試行ログが混在しうる。 */
  events: AdminLogEvent[];
  /**
   * これより古いイベントを取得するためのトークン（`?cursor=`にそのまま渡す）。
   * これ以上古いイベントが無ければ null。
   */
  nextBackwardToken: string | null;
  /**
   * `logStreamFound`がfalseの場合のフォールバック。UserData(bootstrap)段階の失敗は
   * awslogsドライバに乗らないため、EC2のコンソール出力を代替表示する
   * （リクエストで`instanceId`が渡され、かつインスタンスの終了から時間が経っておらず
   * 取得できた場合のみ非null）。
   */
  consoleOutput: string | null;
}

/**
 * 管理画面から緊急停止したジョブに記録するエラー文言（`JobRecord.error`）。
 * ワーカー自身やStep Functionsの失敗と区別できるよう、専用の文言を定数化する。
 */
export const ADMIN_STOPPED_JOB_ERROR = "管理者により停止されました";

/** POST /admin/jobs/{jobId}/stop のレスポンス（Issue #59）。 */
export interface AdminStopJobResponse {
  jobId: string;
  /**
   * 停止後のジョブ状態。通常は `failed` だが、停止処理中にワーカーが完走していた
   * 場合のみ `done`（確定した完了を後から `failed` で潰さないため、API側は
   * `done` のジョブ状態を上書きしない。Step Functions実行の停止とインスタンスの
   * 終了自体は実施済み）。
   */
  status: JobStatus;
  /**
   * Step Functions実行に`StopExecution`を発行したか。実行がまだ存在しない
   * （`pending`のまま起動していない・履歴保持期間切れ）場合は false。
   */
  executionStopped: boolean;
  /**
   * EC2インスタンスに`TerminateInstances`を発行したか。`instanceId`が未記録
   * （まだ起動していない）の場合は false。
   */
  instanceTerminated: boolean;
  /**
   * 自宅ワーカー（Issue #49）への割り当てを解除したか。EC2ワーカーのジョブ・
   * 未割り当てのジョブでは false（解除処理自体は冪等に走るが、解除対象は無い）。
   */
  homeWorkerReleased: boolean;
}

/** POST /admin/jobs/{jobId}/retry のレスポンス（Issue #59）。 */
export interface AdminRetryJobResponse {
  /** 複製元（＝リクエストしたパスの）ジョブID。 */
  sourceJobId: string;
  /** 新しく作成して起動したジョブID。管理画面はこのIDの詳細画面へ誘導する。 */
  jobId: string;
  /** 新しいジョブの状態（常に `queued`）。 */
  status: JobStatus;
}

/** GET /admin/costs の既定・上限バケット数。 */
export const ADMIN_COST_BUCKET_DEFAULT_LIMIT = 30;
export const ADMIN_COST_BUCKET_MAX_LIMIT = 120;

/** コスト集計の1バケット（1日・1週・1ヶ月ぶん）。 */
export interface AdminCostBucket {
  /**
   * バケットのキー（`costBucketKey()`。daily/weeklyは`YYYY-MM-DD`、
   * weeklyはその週の月曜日、monthlyは`YYYY-MM`。すべてUTC基準）。
   */
  key: string;
  /** このバケットに属するジョブ数。 */
  jobCount: number;
  /** うち`done`で終わったジョブ数。 */
  doneCount: number;
  /** うち`failed`で終わったジョブ数。 */
  failedCount: number;
  /**
   * うち自宅ワーカー（Issue #49）が実行したジョブ数。EC2課金が発生しないぶん
   * バケットの合計額が下がるため、「安いのは自宅ワーカーが吸収したからなのか、
   * そもそも録画数が少なかったのか」を区別できるようにする。
   */
  homeWorkerJobCount: number;
  breakdown: CostBreakdown;
  /** `breakdown`の合計（USD）。CloudFrontの配信料は含まない（`cloudFront`参照）。 */
  totalUsd: number;
  /** 課金対象と見なしたEC2稼働時間の合計（秒）。 */
  billedSeconds: number;
  /** CloudFront配信量の見積り合計（バイト）。 */
  deliveryBytes: number;
  /** S3保管対象の出力動画サイズ合計（バイト）。 */
  storedBytes: number;
}

/**
 * CloudFrontの月次配信量と無料枠超過（`granularity`によらず常に月次で返す）。
 * 無料枠1TB/月はアカウント単位・月単位でしか判定できず、日次・週次バケットへは
 * 原理的に配分できないため、バケットとは別系統の情報として持つ。
 */
export interface AdminCloudFrontMonth {
  /** `YYYY-MM`（UTC）。 */
  month: string;
  deliveryBytes: number;
  deliveryGb: number;
  /** 無料枠を超えた分（GB）。0なら課金は発生していない見込み。 */
  overageGb: number;
  usd: number;
  /**
   * CloudWatch `AWS/CloudFront` 名前空間の `BytesDownloaded` から取得した実配信量
   * （バイト、Issue #163）。`deliveryBytes`（「720p版が1回ダウンロードされる」前提の
   * ジョブ単位推定の積み上げ）とは独立した実測値で、両者の乖離を見るために併記する。
   * 取得に失敗した場合（権限不足・メトリクスがまだ存在しない等）は null
   * （`apps/api/src/cloudfrontMetrics.ts`）。
   */
  measuredDeliveryBytes: number | null;
}

/**
 * 推定の確からしさ。コスト算出用フィールド（`launchedAt`・`spotPricePerHour`・
 * `outputBytes`）はIssue #60で追加したもので、それ以前のジョブは値を持たない。
 * 「いま見ている数字のうちどれだけが実測でどれだけが仮定か」を画面に出すために返す。
 */
export interface AdminCostQuality {
  /** `launchedAt`が無く、稼働時間をフォールバック値で代用したジョブ数。 */
  assumedDurationJobs: number;
  /** `spotPricePerHour`が無く、フォールバック単価を使ったジョブ数。 */
  fallbackSpotPriceJobs: number;
  /** 出力動画があるのにサイズが記録されておらず、S3/配信量が過小になるジョブ数。 */
  unknownOutputSizeJobs: number;
}

/** GET /admin/costs のレスポンス（Issue #60）。 */
export interface AdminCostSummaryResponse {
  granularity: CostGranularity;
  /** 集計対象になったジョブ総数（返したバケットに含まれるものだけを数える）。 */
  jobCount: number;
  /** 新しい順。最大`limit`件。 */
  buckets: AdminCostBucket[];
  /** 新しい順、最大12ヶ月ぶん。 */
  cloudFront: AdminCloudFrontMonth[];
  quality: AdminCostQuality;
  /** 全期間（返したバケットの範囲外も含む）のジョブ数。取りこぼしの検知用。 */
  totalJobCount: number;
}

/**
 * GET /admin/analytics の集計期間（日数）の既定・上限（Issue #149）。
 * `AnalyticsEventsTable`はPK=eventDateなので、期間内の日数ぶんだけQueryを発行する
 * （`apps/api/src/adminAnalytics.ts`）。上限は`AnalyticsEventsTable`のTTL（180日、
 * `apps/api/src/analytics.ts`の`ANALYTICS_EVENT_TTL_DAYS`）より十分小さい値にして、
 * 1リクエストのLambda実行時間を抑える。
 */
export const ADMIN_ANALYTICS_DEFAULT_DAYS = 30;
export const ADMIN_ANALYTICS_MAX_DAYS = 90;

/** 集計対象にする内訳の上位件数（`apps/api/src/adminAnalytics.ts`の`topEntries()`）。 */
export const ADMIN_ANALYTICS_BREAKDOWN_LIMIT = 10;

/** 参照元が無い（直接アクセス・アプリ内遷移）ことを表す内訳キー。 */
export const ADMIN_ANALYTICS_DIRECT_LABEL = "(direct)";
/** 国・言語・ブラウザ/OS等が不明（`CloudFront-Viewer-Country`の取得元にCloudFrontを
 * 経由しないリクエスト等）であることを表す内訳キー。 */
export const ADMIN_ANALYTICS_UNKNOWN_LABEL = "(unknown)";

/** 内訳の1行分（キーとその出現回数）。 */
export interface AdminAnalyticsBreakdownItem {
  key: string;
  count: number;
}

/** 集計期間内の1日ぶん（UTC基準の`YYYY-MM-DD`）。 */
export interface AdminAnalyticsDailyBucket {
  date: string;
  pageviews: number;
  /**
   * その日の`visitorHash`のユニーク件数。**日をまたいだ人数の重複排除はできない**
   * （ハッシュ化訪問者IDのsaltが日次ローテーションのため、`docs/decisions/0026`）。
   * 同一人物が2日訪れれば2としてカウントされる。
   */
  uniqueVisitors: number;
  parseErrors: number;
}

/**
 * GET /admin/analytics のレスポンス（Issue #149）。ユニーク訪問者数だけでなく
 * ページビュー数・パースエラー件数、および属性別の内訳（`breakdowns`）を返す。
 */
export interface AdminAnalyticsSummaryResponse {
  /** リクエストされた集計日数（`days`クエリパラメータをクランプした値）。 */
  days: number;
  /** 集計期間の先頭・末尾（両端含む、UTC基準の`YYYY-MM-DD`）。 */
  from: string;
  to: string;
  /** 古い順（時系列グラフ用）。 */
  daily: AdminAnalyticsDailyBucket[];
  totals: {
    pageviews: number;
    /**
     * `daily[].uniqueVisitors`の単純合計。**期間全体のユニーク訪問者数ではない**
     * （上記`uniqueVisitors`の注記と同じ理由）。名前を`uniqueVisitors`ではなく
     * `uniqueVisitorDays`にしているのはこの誤解を避けるため。
     */
    uniqueVisitorDays: number;
    parseErrors: number;
  };
  /** 集計期間内での属性別の内訳。いずれも件数の多い順、最大`ADMIN_ANALYTICS_BREAKDOWN_LIMIT`件。 */
  breakdowns: {
    /** ページパス別（`pageview`イベントのみ）。 */
    paths: AdminAnalyticsBreakdownItem[];
    /** 参照元ホスト別（`pageview`イベントのみ）。参照元が無ければ`ADMIN_ANALYTICS_DIRECT_LABEL`。 */
    referrers: AdminAnalyticsBreakdownItem[];
    /** 国別（`CloudFront-Viewer-Country`、全イベント種別）。 */
    countries: AdminAnalyticsBreakdownItem[];
    /** 言語別（`Accept-Language`の主言語タグ、全イベント種別）。 */
    languages: AdminAnalyticsBreakdownItem[];
    /** デバイスカテゴリ別（`pageview`イベントのみ）。 */
    deviceCategories: AdminAnalyticsBreakdownItem[];
    /** ブラウザ系統別（全イベント種別）。 */
    browserFamilies: AdminAnalyticsBreakdownItem[];
    /** OS系統別（全イベント種別）。 */
    osFamilies: AdminAnalyticsBreakdownItem[];
    /** `utm_source`別（`pageview`イベントのみ、値がある場合のみ集計）。 */
    utmSources: AdminAnalyticsBreakdownItem[];
    /** リプレイのパース失敗コード別（`parse_error`イベントのみ）。 */
    parseErrorCodes: AdminAnalyticsBreakdownItem[];
    /** パース失敗時に検出されたタイトル別（`errorCode: "unsupported_game"`のみ判明）。 */
    parseErrorGames: AdminAnalyticsBreakdownItem[];
    /**
     * パース失敗時のマジック・版番号別（`magic`を送ってきた`parse_error`のみ、Issue #469）。
     * キーは`formatParseErrorVersionLabel()`の形式（例: `"T6RP 0x0201"`、版番号が無ければ`"T6RP"`）。
     */
    parseErrorVersions: AdminAnalyticsBreakdownItem[];
  };
}
