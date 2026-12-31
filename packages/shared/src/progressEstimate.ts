import type { GameId } from "./games.js";
import type { RecordingStep } from "./recordingPlan.js";

/**
 * ジョブの所要時間の見積もり（Issue #519、`docs/decisions/0102`）。ジョブページの進捗バー・残り時間と、
 * アップロード画面の推定時間が同じ値を使う。**値はすべて本番のログか実測の中央値**で、悲観的な余裕は
 * 入れていない（入れると、開始直後に実際の2倍以上の残り時間を出してしまう）。
 */
export interface PhaseEstimate {
  /** `launching`: ワーカーの割り当てから録画フェーズに入るまで。 */
  launching: number;
  /** `recording`のうち、尺によらない分（ゲームの起動・メニュー操作・終了検知・音声の結合）。 */
  recordingStartup: number;
  /** `recording`のうち、リプレイの再生にかかる分（尺÷段の実時間効率）。 */
  recording: number;
  converting: number;
  /** `uploading`: 変換と並列に送った生データの残りと、配信版の転送。 */
  uploading: number;
}

/** 推定尺が不明なジョブの、バーの目盛り用の尺（秒）。根拠が無いので残り時間の表示には使わないこと。 */
export const FALLBACK_CONTENT_SECONDS = 10 * 60;

const MIB = 1024 * 1024;

interface WorkerEstimate {
  launchingSeconds: number;
  recordingStartupSeconds: number;
  uploadBytesPerSecond: number;
}

/** 本番ログ（2026-12-15〜29）の中央値。EC2は同じリージョンのS3へ送るので転送はほぼ一瞬。 */
const HOME_WORKER_ESTIMATE: WorkerEstimate = {
  launchingSeconds: 9,
  recordingStartupSeconds: 30,
  uploadBytesPerSecond: 10 * MIB,
};
const EC2_WORKER_ESTIMATE: WorkerEstimate = {
  launchingSeconds: 56,
  recordingStartupSeconds: 30,
  uploadBytesPerSecond: 200 * MIB,
};

interface TitleEstimate {
  /** 配信用変換の速さ（尺÷実時間）。 */
  converting: { home: number; twoXl: number; fourXl: number };
  /** 尺1秒あたりの大きさ（MiB）。 */
  rawMib: number;
  deliveryMib: number;
}

function title(
  home: number,
  twoXl: number,
  fourXl: number,
  rawMib: number,
  deliveryMib: number,
): TitleEstimate {
  return { converting: { home, twoXl, fourXl }, rawMib, deliveryMib };
}

const DEFAULT_TITLE_ESTIMATE = title(5.7, 7, 7, 0.7, 1);

/**
 * 引数は、変換の速さ（自宅・`.2xlarge`帯・`.4xlarge`帯）と、生データ・配信版の大きさ。変換の速さは2026-12-26以降の
 * 本番ジョブの中央値で、ジョブが無い組は同じ解像度のほかのタイトルか自宅機での実測から補った
 * （`docs/reports/2026-12-29-home-worker-single-job-speed.md`）。
 */
const TITLE_ESTIMATES: Readonly<Partial<Record<GameId, TitleEstimate>>> = {
  th06: title(9.4, 9.6, 9.6, 0.34, 0.53),
  th06c: title(8.4, 7.1, 7.1, 0.42, 0.64),
  th06nc: title(8.2, 7.2, 7.2, 0.7, 0.66),
  th07: title(7.4, 9, 9, 0.6, 0.88),
  th08: title(7.5, 7.5, 7.5, 0.7, 1.02),
  th09: title(6.6, 6.5, 6.5, 0.9, 1.28),
  th10: title(8.4, 6.9, 6.9, 0.74, 1.06),
  th11: title(7, 6.5, 6.5, 0.66, 0.98),
  th12: title(7.5, 7.9, 7.9, 0.66, 0.96),
  th128: title(7.5, 6.5, 6.5, 0.89, 1.27),
  th13: title(7.3, 7.9, 7.9, 0.59, 0.87),
  th14: title(3.2, 2.7, 4.7, 1.85, 2.09),
  th15: title(3.2, 2.7, 4.6, 2.49, 2.83),
  th16: title(3.5, 2.7, 4.9, 2.17, 2.47),
  th17: title(3, 2.7, 5, 2.26, 2.39),
  // docs/reports/2026-12-30-th18-ec2-verification.md・2026-12-30-th18-local-verification.md
  th18: title(4.1, 2.9, 5.2, 1.73, 2.05),
  th20: title(3.5, 2.7, 4.9, 2.02, 2.24),
};

function titleEstimateOf(game: GameId): TitleEstimate {
  return TITLE_ESTIMATES[game] ?? DEFAULT_TITLE_ESTIMATE;
}

function convertingRateOf(estimate: TitleEstimate, step: RecordingStep): number {
  if (step.kind === "home") {
    return estimate.converting.home;
  }
  return step.instanceTypes.some((type) => type.endsWith(".4xlarge"))
    ? estimate.converting.fourXl
    : estimate.converting.twoXl;
}

/** 段`step`で録ったときの、各フェーズの所要時間（秒）。 */
export function estimatePhases(
  game: GameId,
  step: RecordingStep,
  contentSeconds: number,
): PhaseEstimate {
  const worker = step.kind === "home" ? HOME_WORKER_ESTIMATE : EC2_WORKER_ESTIMATE;
  const estimate = titleEstimateOf(game);
  const converting = contentSeconds / convertingRateOf(estimate, step);
  // 生データは変換と並列に送り始める（`docs/decisions/0097`）。変換中に送り切れない分だけが残る。
  const rawSeconds = (contentSeconds * estimate.rawMib * MIB) / worker.uploadBytesPerSecond;
  const deliverySeconds = (contentSeconds * estimate.deliveryMib * MIB) / worker.uploadBytesPerSecond;
  return {
    launching: worker.launchingSeconds,
    recordingStartup: worker.recordingStartupSeconds,
    recording: contentSeconds / (step.estimatedRealtimeFactor ?? 1),
    converting,
    uploading: Math.max(0, rawSeconds - converting) + deliverySeconds,
  };
}

export function totalPhaseSeconds(estimate: PhaseEstimate): number {
  return (
    estimate.launching +
    estimate.recordingStartup +
    estimate.recording +
    estimate.converting +
    estimate.uploading
  );
}
