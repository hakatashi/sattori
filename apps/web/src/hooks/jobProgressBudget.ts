import {
  estimatePhases,
  FALLBACK_CONTENT_SECONDS,
  recordingPlanFor,
  type GetJobResponse,
  type JobStatus,
  type PhaseEstimate,
} from "@sattori/shared";

/**
 * ジョブページの進捗バーと残り時間の計算（Issue #519、`docs/decisions/0102`）。
 *
 * - **バー**はフェーズごとの見積もり（`PhaseEstimate`）を固定の重みにして進める。実測の速度やアップロードの
 *   サイズで重みを変えないので、フェーズをまたいでも後退しない。
 * - **残り時間**だけを、進行中のフェーズの実測の速度で補正する。
 */

/** done になるまで到達させない上限(%)。 */
export const OVERALL_PROGRESS_CAP_PERCENT = 99;

/**
 * フェーズの経過が「見積もり × この係数 + 猶予」を超えたらリトライを疑う。見積もりは中央値なので、
 * 短いジョブの数十秒のぶれで誤って出ないよう、固定の猶予も足す。
 */
export const PHASE_OVERRUN_FACTOR = 2;
export const PHASE_OVERRUN_GRACE_SECONDS = 60;

/** 実測の速度をこの秒数ぶん観測したら、見積もりの速度を使うのをやめる。それまでは線形に混ぜる。 */
export const RATE_BLEND_SECONDS = 120;

const FALLBACK_ESTIMATE: PhaseEstimate = {
  launching: 30,
  recordingStartup: 30,
  recording: FALLBACK_CONTENT_SECONDS,
  converting: FALLBACK_CONTENT_SECONDS / 5,
  uploading: 30,
};

/** 進捗の分母（秒）。リプレイの尺が不明なら仮の値で、残り時間を出す根拠にはならない。 */
export function contentSecondsOf(job: Pick<GetJobResponse, "replayInfo">): number {
  return job.replayInfo?.estimatedDurationSeconds ?? FALLBACK_CONTENT_SECONDS;
}

/** APIが見積もりを返さなければ、タイトルの最初の段で見積もる。 */
export function phaseEstimateOf(
  job: Pick<GetJobResponse, "game" | "phaseEstimate" | "replayInfo">,
): PhaseEstimate {
  if (job.phaseEstimate) {
    return job.phaseEstimate;
  }
  const step = recordingPlanFor(job.game)[0];
  return step ? estimatePhases(job.game, step, contentSecondsOf(job)) : FALLBACK_ESTIMATE;
}

/** 現在のフェーズの中での位置。 */
export interface PhasePosition {
  status: JobStatus;
  /** フェーズに入ってからの実時間（秒）。 */
  elapsedSeconds: number;
  /** ワーカーが報告した量。録画・変換は尺の秒数、アップロードはバイト数。報告が無ければ null。 */
  progress: number | null;
  /** `progress`の分母。不明なら null。 */
  total: number | null;
}

/** 実測の速度。`secondsPerUnit`は`progress`の1単位あたりの実時間、`observedSeconds`は観測した長さ。 */
export interface ObservedRate {
  secondsPerUnit: number;
  observedSeconds: number;
}

function progressRatio(position: PhasePosition): number | null {
  const { progress, total } = position;
  if (progress === null || progress <= 0 || total === null || total <= 0) {
    return null;
  }
  return Math.min(1, progress / total);
}

/**
 * 現在のフェーズの残り（秒）。進捗の報告が届くまでは経過時間で、届いてからは残りの量と速度で求める。
 * `rate`が null なら見積もりの速度をそのまま使う。
 */
function remainingInPhase(
  position: PhasePosition,
  /** 進捗が動き出す前の待ち（録画の起動の分）。 */
  startupSeconds: number,
  /** 進捗が0から`total`まで進むのにかかる見積もり。 */
  workSeconds: number,
  rate: ObservedRate | null,
): number {
  const ratio = progressRatio(position);
  if (ratio === null) {
    return Math.max(0, startupSeconds - position.elapsedSeconds) + workSeconds;
  }
  const total = position.total ?? 0;
  const observedWork = rate ? rate.secondsPerUnit * total : workSeconds;
  const weight = rate ? Math.min(1, rate.observedSeconds / RATE_BLEND_SECONDS) : 0;
  return (1 - ratio) * ((1 - weight) * workSeconds + weight * observedWork);
}

/** 完了までの残り（秒）。 */
export function computeRemainingSeconds(
  estimate: PhaseEstimate,
  position: PhasePosition,
  rate: ObservedRate | null,
): number {
  const { launching, recordingStartup, recording, converting, uploading } = estimate;
  switch (position.status) {
    case "pending":
    case "queued":
      return launching + recordingStartup + recording + converting + uploading;
    case "launching":
      return (
        Math.max(0, launching - position.elapsedSeconds) +
        recordingStartup + recording + converting + uploading
      );
    case "recording":
      return remainingInPhase(position, recordingStartup, recording, rate) + converting + uploading;
    case "converting":
      return remainingInPhase(position, 0, converting, rate) + uploading;
    case "uploading":
      return remainingInPhase(position, 0, uploading, rate);
    case "done":
    case "failed":
      return 0;
  }
}

/** 全体の進捗(%)。フェーズの重みは見積もりで固定なので、同じ試行の中では後退しない。 */
export function computeOverallPercent(estimate: PhaseEstimate, position: PhasePosition): number {
  const { launching, recordingStartup, recording, converting, uploading } = estimate;
  const total = launching + recordingStartup + recording + converting + uploading;
  const ratio = progressRatio(position);
  let elapsed: number;
  switch (position.status) {
    case "pending":
    case "queued":
    case "failed":
      elapsed = 0;
      break;
    case "launching":
      elapsed = Math.min(position.elapsedSeconds, launching);
      break;
    case "recording":
      elapsed =
        launching +
        (ratio === null
          ? Math.min(position.elapsedSeconds, recordingStartup)
          : recordingStartup + ratio * recording);
      break;
    case "converting":
      elapsed = launching + recordingStartup + recording + (ratio ?? 0) * converting;
      break;
    case "uploading":
      elapsed = total - uploading + (ratio ?? 0) * uploading;
      break;
    case "done":
      return 100;
  }
  return total > 0
    ? Math.min(OVERALL_PROGRESS_CAP_PERCENT, Math.max(0, (elapsed / total) * 100))
    : 0;
}

/** 残り分数(切り上げ)。未完了のうちは1分より小さくしない。 */
export function toRemainingMinutes(remainingSeconds: number): number {
  return Math.max(1, Math.ceil(remainingSeconds / 60));
}

/** フェーズ全体の見積もり（秒）。リトライの疑いの判定に使わないフェーズは null。 */
export function phaseBudgetSeconds(status: JobStatus, estimate: PhaseEstimate): number | null {
  switch (status) {
    case "launching":
      return estimate.launching;
    case "recording":
      return estimate.recordingStartup + estimate.recording;
    case "converting":
      return estimate.converting;
    case "uploading":
      return estimate.uploading;
    default:
      return null;
  }
}

export function isPhaseOverrun(budgetSeconds: number | null, elapsedSeconds: number): boolean {
  return (
    budgetSeconds !== null &&
    elapsedSeconds > budgetSeconds * PHASE_OVERRUN_FACTOR + PHASE_OVERRUN_GRACE_SECONDS
  );
}
