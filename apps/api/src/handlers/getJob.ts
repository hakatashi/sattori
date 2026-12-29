import type { APIGatewayProxyHandlerV2 } from "aws-lambda";
import {
  FALLBACK_CONTENT_SECONDS,
  calculateDownloadExpiresAt,
  type GetJobResponse,
  type JobRecord,
  type PhaseEstimate,
  captureModeOf,
  currentRecordingStep,
  estimatePhases,
  isTerminalStatus,
  recordingPlanOf,
  recordingSpeedOf,
} from "@sattori/shared";
import { loadConfig } from "../config.js";
import { buildCdnUrl, buildVideoDownloadUrl } from "../downloads.js";
import { error, json } from "../http.js";
import { getJob } from "../jobs.js";

/** 進行中のジョブのフェーズごとの見積もり（Issue #519）。段が未割り当てなら、最初に試す段で見積もる。 */
function phaseEstimateOf(job: JobRecord): { phaseEstimate?: PhaseEstimate } {
  if (isTerminalStatus(job.status) || captureModeOf(job.options) !== "frameSync") {
    return {};
  }
  const step =
    recordingPlanOf(job).find((candidate) => candidate.id === job.recordingStepId) ??
    currentRecordingStep(job);
  if (!step) {
    return {};
  }
  // フロントは`replayInfo`の尺を進捗の分母に使うので、同じ値から見積もる。
  const contentSeconds =
    job.replayInfo?.estimatedDurationSeconds ??
    job.estimatedDurationSeconds ??
    FALLBACK_CONTENT_SECONDS;
  return { phaseEstimate: estimatePhases(job.game, step, contentSeconds) };
}

/**
 * GET /jobs/{jobId}
 * ジョブの現在状態を返す（ページBがポーリングで利用）。
 * 完了時は CloudFront 経由のダウンロードURLを返す。
 */
export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const config = loadConfig();
  const jobId = event.pathParameters?.jobId;
  if (!jobId) {
    return error(400, "invalid_request", "jobId が指定されていません");
  }

  const job = await getJob(config.jobsTable, jobId);
  if (!job) {
    return error(404, "not_found", "ジョブが見つかりません");
  }

  // `outputPath` は録画の生データ、`outputPath720p` は配信版を指す（Issue #494）。
  // それより前に完了したジョブには、720p版が無く `outputPath` に**配信版そのもの**が
  // 入ったもの（th06nc・倍速録画など）がある。ファイル名の ` #raw` 接尾辞を
  // それには付けないよう、720p版の有無で役割を見分ける。
  const outputPathVariant = job.outputPath720p === null ? "delivery" : "raw";
  const downloadUrl =
    job.status === "done" && job.outputPath
      ? buildVideoDownloadUrl(config.cdnDomain, job.outputPath, job, outputPathVariant)
      : null;
  const downloadUrl720p =
    job.status === "done" && job.outputPath720p
      ? buildVideoDownloadUrl(config.cdnDomain, job.outputPath720p, job, "delivery")
      : null;
  // ページBのプレビュープレイヤー(Issue #71)用のURL。ダウンロード用と違い
  // `response-content-disposition`を付けない(付けるとCloudFrontのキャッシュキーが
  // 変わってしまい、ダウンロードとプレビューでキャッシュを共有できない)。
  // 720p版を優先するのは、主要ダウンロードボタンと同じ「ユーザーが受け取る成果物」を
  // そのまま見せるため(ウォーターマークもこちらにのみ合成されている)。
  const previewOutputPath =
    job.status === "done" ? (job.outputPath720p ?? job.outputPath ?? null) : null;
  const previewVideoUrl = previewOutputPath
    ? buildCdnUrl(config.cdnDomain, previewOutputPath)
    : null;
  // プレビュー画像は録画・変換の進行中の進捗表示サムネイルに加え、完了後は
  // (posterImageUrlが無い場合の)プレビュープレイヤーの poster フォールバックとして
  // 使う。失敗後は表示しない。
  const previewImageUrl =
    (job.status === "recording" ||
      job.status === "converting" ||
      job.status === "uploading" ||
      job.status === "done") &&
    job.previewImagePath
      ? buildCdnUrl(config.cdnDomain, job.previewImagePath)
      : null;
  // 完了後のプレビュープレイヤー専用のposter(Issue #171)。配信版動画の90%地点の
  // フレームを切り出したもので、previewImageUrlより動画の内容を反映している。
  // 抽出に失敗した・このフィールド追加より前の旧ジョブではnull(フロント側で
  // previewImageUrlへフォールバック)。
  const posterImageUrl =
    job.status === "done" && job.posterImagePath
      ? buildCdnUrl(config.cdnDomain, job.posterImagePath)
      : null;

  const response: GetJobResponse = {
    jobId: job.jobId,
    game: job.game,
    status: job.status,
    downloadUrl,
    downloadUrl720p,
    downloadExpiresAt: job.status === "done" ? calculateDownloadExpiresAt(job.doneAt) : null,
    error: job.error,
    // `errorCode`はIssue #138で追加した属性のため、それ以前に失敗した旧ジョブでは
    // DynamoDB上に属性自体が無く`undefined`になりうる（`replayInfo`と同じ理由）。
    errorCode: job.errorCode ?? null,
    updatedAt: job.updatedAt,
    progress: job.progress,
    // `errorCode`と同じ理由（Issue #202フォローアップ追加より前の旧ジョブでは
    // 属性自体が無く`undefined`になりうる）。
    uploadTotalBytes: job.uploadTotalBytes ?? null,
    previewVideoUrl,
    previewImageUrl,
    posterImageUrl,
    replayInfo: job.replayInfo ?? null,
    // 廃止した倍速録画の過去のジョブだけが1以外になる。
    recordingSpeed: recordingSpeedOf(job.options),
    captureMode: captureModeOf(job.options),
    ...phaseEstimateOf(job),
    // `errorCode`と同じ理由（Issue #103追加より前の旧ジョブでは属性自体が無く
    // `undefined`になりうる）で`?? null`を通す。
    desyncDetected: job.desyncDetected ?? null,
    // 同じ理由（Issue #161追加より前の旧ジョブでは属性自体が無く`undefined`になりうる）。
    timedOut: job.timedOut ?? null,
  };
  return json(200, response);
};
