import type { GameId } from "./games.js";
import { SUPPORTED_GAME_IDS } from "./games.js";
import { NATIVE_RECORDING_SPEED } from "./recordingSpeed.js";
import type { RecordingSpeed } from "./recordingSpeed.js";

/**
 * 録画の段（フォールバック順序、Issue #317、`docs/decisions/0066`）。
 *
 * ジョブはタイトルごとの段の配列（`RECORDING_PLANS`）を先頭から順に試し、ワーカーを1台
 * 割り当てられた段で録画する。**録画方式・インスタンスタイプ・リージョンはすべて段が決める**。フォールバック先を足す・入れ替える・速度を変えるときはこの配列を書き換えるだけで
 * 済むようにしてあるので、起動側（`apps/api`）に段やタイトルごとの分岐を書かないこと。
 *
 * ## 段を進める契機
 *
 * 使い切った段は`JobRecord.capacityExhaustedTargets`へ記録し、同じジョブでは二度と試さない
 * （`docs/decisions/0063`）。
 *
 * - EC2の段の全サブネット×全候補がSpot在庫の枯渇で失敗した
 * - リプレイの推定尺が段の`maxEstimatedDurationSeconds`を超えている
 *
 * どちらも`Launch`（`apps/api/src/handlers/sfn/launch.ts`）が書く。
 *
 * 自宅ワーカーの段はclaimされなくても記録しない（リトライのたびにもう一度オファーする）。
 * 全段を使い切ったジョブは`capacity_exhausted`で失敗する。
 *
 * ## 配列の制約（`recordingPlan.test.ts`で守っている）
 *
 * - 段の`id`は配列の中で一意にする。デプロイの時点で走っているジョブの記録を読み違えないよう、
 *   既存の`id`の意味は変えないこと。
 * - `region`は一次リージョンだけ。それ以外のリージョンにはLaunch Template・AMI・出力バケットが無い
 *   （`apps/api/src/ec2.ts`）。
 *
 * ## 撤去したGPUの段
 *
 * かつて全段の最後などにGPU（`g6f.2xlarge`、実時間の倍速・等倍）の段があったが廃止した
 * （`docs/decisions/0098`）。過去のジョブの記録には段の`id` `gpu:eu-south-2`・`gpu:eu-north-1`が
 * 残り、コスト推定（`cost.ts`）が読むので、`gpu:`で始まる`id`を別の意味で使い回さないこと。
 *
 * **インスタンスタイプ・録画速度の変更は必ず実機検証を経ること**（AGENTS.md §3）。
 * 2026-11-08時点の経路と費用は
 * `docs/reports/2026-11-08-recommended-speed-fallback-order-and-cost.md`。
 */
export type RecordingStep = HomeRecordingStep | Ec2RecordingStep;

/**
 * 録画方式（Epic #399、Issue #387）。
 *
 * - `realtime`: ゲームを実時間で動かし、外からx11grabで取り込む（従来の方式）。`speed`で倍速にする（低速録画は廃止、Issue #391）。
 * - `frameSync`: ゲームのPresentごとにMODがバックバッファを書き出し、タイマーを仮想化して1フレーム
 *   1/60秒ずつ進める。倍率という概念が無いので`speed`は1固定で、`FPS_LIMIT_TARGET_HZ`とは併用できない。
 *
 * ワーカーへは`CAPTURE_MODE=frame_sync`として渡す（`apps/api/src/workerEnv.ts`）。
 */
export type CaptureMode = "realtime" | "frameSync";

/** 型で`frameSync`と`speed !== 1`の組み合わせを作れなくする。 */
export type StepCapture =
  | { captureMode: "realtime"; speed: RecordingSpeed }
  | { captureMode: "frameSync"; speed: 1 };

/** 段の種類によらない任意の設定。 */
export interface RecordingStepLimits {
  /**
   * リプレイの推定尺（`JobRecord.estimatedDurationSeconds`）がこれを超えるジョブは、この段を飛ばす
   * （`remainingRecordingSteps()`）。1280x960タイトルの2xlarge段のように、尺の長いリプレイでは
   * 上限に当たりうる段への保険。推定尺が不明（null）のジョブは飛ばさない。
   */
  maxEstimatedDurationSeconds?: number;
  /**
   * 実時間効率（1.0なら尺と同じ時間で録れる）。フロントのETA用で、frameSyncの段はCPUの性能で
   * 速度が決まるため段ごとに実測値を入れる。未設定ならETAは従来の見積もり（`recordingSpeed`）。
   */
  estimatedRealtimeFactor?: number;
}

/** 自宅ワーカーへのオファー（Issue #49）。 */
export type HomeRecordingStep = {
  id: string;
  kind: "home";
} & StepCapture &
  RecordingStepLimits;

/** EC2 Spotの1段。全サブネット×候補タイプを1回の`CreateFleet`に渡す。 */
export type Ec2RecordingStep = {
  id: string;
  kind: "ec2";
  /**
   * `gpu`は廃止した（`docs/decisions/0098`）。過去の実験ジョブの`experiment.step`に残っているので
   * 読み取りのために型には残すが、起動はできない（`apps/api/src/ec2.ts`の`launchTierFor()`）。
   */
  platform: "gpu" | "cpu";
  region: string;
  instanceTypes: readonly string[];
} & StepCapture &
  RecordingStepLimits;

/** 一次リージョン（`AGENTS.md` §2）。 */
export const PRIMARY_RECORDING_REGION = "eu-south-2";

/**
 * フレーム同期（`captureMode: "frameSync"`）の`.2xlarge`帯の候補。フレーム同期ではインスタンスタイプの違いが
 * 録画の品質に影響せず**速度だけが変わる**ので（Epic #399のユーザー判断、`docs/decisions/0078`）、新しい
 * タイプを足すときの実機検証は要らない（必要なら簡単な速度検証だけ）。c7i/c7a/m7iの`.2xlarge`は運用実績が
 * ある（`docs/decisions/0042`）。タイプごとに独立したSpotプールを持つので、1タイプだけだと枯渇時に起動できない。
 */
export const FRAME_SYNC_2XLARGE_INSTANCE_TYPES = [
  "c7i.2xlarge", // 8vCPU。docs/reports/2026-11-22-th12-th15-frame-sync-ec2-verification.md で実測
  "c7a.2xlarge", // 運用実績あり（0042）
  "m7i.2xlarge", // 運用実績あり（0042）
] as const;

/** フレーム同期の`.4xlarge`帯の候補。`c7i.4xlarge`はth13・th15・th20での運用実績がある。 */
export const FRAME_SYNC_4XLARGE_INSTANCE_TYPES = [
  "c7i.4xlarge", // 16vCPU/32GiB。docs/reports/2026-11-22-th12-th15-frame-sync-ec2-verification.md で実測
] as const;

/** 自宅ワーカーへのオファー（フレーム同期）。 */
function homeFrameSyncStep(limits: RecordingStepLimits = {}): HomeRecordingStep {
  return { id: "home", kind: "home", captureMode: "frameSync", speed: 1, ...limits };
}

/** フレーム同期のCPUの段（`.2xlarge`帯・`.4xlarge`帯）。段の`id`は帯ごとに固定（既存ジョブの記録と互換にする）。 */
function frameSyncCpuStep(tier: "2xl" | "4xl", limits: RecordingStepLimits = {}): Ec2RecordingStep {
  return {
    id: `cpu-fs-${tier}:${PRIMARY_RECORDING_REGION}`,
    kind: "ec2",
    platform: "cpu",
    region: PRIMARY_RECORDING_REGION,
    instanceTypes: tier === "2xl" ? FRAME_SYNC_2XLARGE_INSTANCE_TYPES : FRAME_SYNC_4XLARGE_INSTANCE_TYPES,
    captureMode: "frameSync",
    speed: 1,
    ...limits,
  };
}

/**
 * 1280x960のタイトル（th15・th20）の`.2xlarge`帯のフレーム同期の段を飛ばす推定尺（秒）。th15を2xlargeで録ると総所要時間は
 * 尺の約2.2倍（2割遅ければ約2.5倍）になり、尺が約58〜68分を超えるとStep Functionsの150分に届くための保険
 * （Epic #399の点検では本番の過去ジョブ631件で該当0件）。
 */
export const FRAME_SYNC_1280X960_2XL_MAX_ESTIMATED_SECONDS = 55 * 60;

/** フレーム同期の実時間効率（尺÷録画フェーズの実時間）。段ごとの値は下の表。 */
interface FrameSyncFactors {
  home: number;
  twoXl: number;
  fourXl: number;
}

// 実時間効率は、EC2は実験ジョブでの実測（上限解除後の平均速度を切り捨て。th12・th15は
// docs/reports/2026-11-22-th12-th15-frame-sync-ec2-verification.md、それ以外の640x480は
// docs/reports/2026-11-22-th06-to-th13-frame-sync-ec2-verification.md、th20・th06ncは
// docs/reports/2026-11-23-th20-th06nc-frame-sync-ec2-verification.md、th14は
// docs/reports/2026-11-23-th14-frame-sync-ec2-verification.md、th16は
// docs/reports/2026-11-30-th16-ec2-verification.md）、自宅はこのマシンの2並列の実測
// （docs/reports/2026-11-22-worker-frame-sync-full-length-verification.md）。
const TH12_FACTORS: FrameSyncFactors = { home: 2.0, twoXl: 2.2, fourXl: 3.1 };
const TH06_FACTORS: FrameSyncFactors = { home: 3.1, twoXl: 3.9, fourXl: 5.2 };
const TH06C_FACTORS: FrameSyncFactors = { home: 2.2, twoXl: 3.5, fourXl: 4.5 };
const TH07_FACTORS: FrameSyncFactors = { home: 2.8, twoXl: 3.8, fourXl: 5.3 };
const TH08_FACTORS: FrameSyncFactors = { home: 3.2, twoXl: 3.7, fourXl: 5.5 };
const TH09_FACTORS: FrameSyncFactors = { home: 2.3, twoXl: 2.8, fourXl: 4.5 };
const TH10_FACTORS: FrameSyncFactors = { home: 2.7, twoXl: 3.3, fourXl: 4.7 };
const TH11_FACTORS: FrameSyncFactors = { home: 1.9, twoXl: 2.3, fourXl: 3.5 };
const TH128_FACTORS: FrameSyncFactors = { home: 1.7, twoXl: 2.0, fourXl: 2.8 };
const TH13_FACTORS: FrameSyncFactors = { home: 1.3, twoXl: 1.9, fourXl: 2.7 };
const TH06NC_FACTORS: FrameSyncFactors = { home: 0.9, twoXl: 1.2, fourXl: 1.7 };
const TH14_FACTORS: FrameSyncFactors = { home: 0.6, twoXl: 0.75, fourXl: 1.1 };
const TH16_FACTORS: FrameSyncFactors = { home: 0.4, twoXl: 0.8, fourXl: 1.3 };
const TH15_FACTORS: FrameSyncFactors = { home: 0.6, twoXl: 0.95, fourXl: 1.7 };
const TH20_FACTORS: FrameSyncFactors = { home: 0.6, twoXl: 0.95, fourXl: 1.5 };

/**
 * 640x480のタイトルと th06nc（720p）の計画: 自宅 → `.2xlarge`帯 → `c7i.4xlarge`（すべてフレーム同期）。
 * `.2xlarge`帯のほうが実測の推定コストが安いので先（th12・th06〜th13・th06ncで確認）。
 */
function frameSyncLowResPlan(factors: FrameSyncFactors): RecordingStep[] {
  return [
    homeFrameSyncStep({ estimatedRealtimeFactor: factors.home }),
    frameSyncCpuStep("2xl", { estimatedRealtimeFactor: factors.twoXl }),
    frameSyncCpuStep("4xl", { estimatedRealtimeFactor: factors.fourXl }),
  ];
}

/**
 * 1280x960のタイトル（th14・th15・th16・th20）の計画: 自宅 → `c7i.4xlarge` → `.2xlarge`帯（推定尺が長いと飛ばす。すべて
 * フレーム同期）。CPU負荷が高く、`.4xlarge`のほうが速度が単価の比より速いので`.4xlarge`が先。
 */
function frameSync1280Plan(factors: FrameSyncFactors): RecordingStep[] {
  return [
    homeFrameSyncStep({ estimatedRealtimeFactor: factors.home }),
    frameSyncCpuStep("4xl", { estimatedRealtimeFactor: factors.fourXl }),
    frameSyncCpuStep("2xl", {
      maxEstimatedDurationSeconds: FRAME_SYNC_1280X960_2XL_MAX_ESTIMATED_SECONDS,
      estimatedRealtimeFactor: factors.twoXl,
    }),
  ];
}

/**
 * タイトルごとの段（先頭から順に試す）。録画非対応タイトルは持たない（`recordingPlanFor()`）。
 *
 * - 640x480のタイトルと th06nc（720p、MODがBC7テクスチャを展開するCPU描画）: 自宅→`.2xlarge`帯→`c7i.4xlarge`
 *   （`docs/decisions/0078`・`0080`・`0081`）。
 * - th14・th15・th16・th20（1280x960）: CPU負荷が高いので`.4xlarge`帯が先（`docs/decisions/0078`・`0081`・`0085`・`0091`）。
 *
 * すべてフレーム同期で、段によって変わるのは速度だけ（品質は同じ）。
 */
export const RECORDING_PLANS: Readonly<Partial<Record<GameId, readonly RecordingStep[]>>> = {
  th06: frameSyncLowResPlan(TH06_FACTORS),
  th06c: frameSyncLowResPlan(TH06C_FACTORS),
  th07: frameSyncLowResPlan(TH07_FACTORS),
  th08: frameSyncLowResPlan(TH08_FACTORS),
  th09: frameSyncLowResPlan(TH09_FACTORS),
  th10: frameSyncLowResPlan(TH10_FACTORS),
  th11: frameSyncLowResPlan(TH11_FACTORS),
  th12: frameSyncLowResPlan(TH12_FACTORS),
  th128: frameSyncLowResPlan(TH128_FACTORS),
  th13: frameSyncLowResPlan(TH13_FACTORS),
  th14: frameSync1280Plan(TH14_FACTORS),
  th15: frameSync1280Plan(TH15_FACTORS),
  th16: frameSync1280Plan(TH16_FACTORS),
  th20: frameSync1280Plan(TH20_FACTORS),
  th06nc: frameSyncLowResPlan(TH06NC_FACTORS),
};

/** タイトルの段。録画非対応タイトルは空配列（ジョブは作られない）。 */
export function recordingPlanFor(game: GameId): readonly RecordingStep[] {
  return RECORDING_PLANS[game] ?? [];
}

/**
 * ジョブの段の配列。実験ジョブ（`JobRecord.experiment`、Epic #399・Issue #397、`docs/decisions/0075`）は
 * 指定された1段だけ、通常のジョブはタイトルの段（`recordingPlanFor()`）。**段を読む処理は
 * `recordingPlanFor(job.game)`ではなくこれを使うこと**（実験ジョブが自分の段を使えなくなる）。
 */
export function recordingPlanOf(job: {
  game: GameId;
  experiment?: { step: RecordingStep };
}): readonly RecordingStep[] {
  return job.experiment ? [job.experiment.step] : recordingPlanFor(job.game);
}

/** その段で録るときの録画速度。 */
export function recordingSpeedForStep(step: RecordingStep): RecordingSpeed {
  return step.speed;
}

/** ジョブ・リトライが参照する段の状態。 */
export interface RecordingStepState {
  game: GameId;
  /** 実験ジョブの指定。あれば段はこの1段だけ（`recordingPlanOf()`）。 */
  experiment?: { step: RecordingStep };
  capacityExhaustedTargets?: string[];
  /** リプレイの推定尺（秒）。`maxEstimatedDurationSeconds`を持つ段の判定に使う。 */
  estimatedDurationSeconds?: number | null;
}

/** 推定尺が段の`maxEstimatedDurationSeconds`を超えているか（推定尺が不明なら false）。 */
function exceedsMaxDuration(step: RecordingStep, job: RecordingStepState): boolean {
  const limit = step.maxEstimatedDurationSeconds;
  const estimated = job.estimatedDurationSeconds;
  return limit !== undefined && typeof estimated === "number" && estimated > limit;
}

/**
 * 推定尺が長すぎて飛ばす段（`maxEstimatedDurationSeconds`）のうち、まだ使い切りとして記録されていない
 * もの。`Launch`が`capacityExhaustedTargets`へ記録し、理由をログに残す。
 */
export function durationSkippedStepIds(job: RecordingStepState): string[] {
  const exhausted = job.capacityExhaustedTargets ?? [];
  return recordingPlanOf(job)
    .filter((step) => !exhausted.includes(step.id) && exceedsMaxDuration(step, job))
    .map((step) => step.id);
}

/** まだ試せる段（使い切った段・推定尺が上限を超える段を除く）。 */
export function remainingRecordingSteps(job: RecordingStepState): RecordingStep[] {
  const exhausted = job.capacityExhaustedTargets ?? [];
  return recordingPlanOf(job).filter(
    (step) => !exhausted.includes(step.id) && !exceedsMaxDuration(step, job),
  );
}

/** 次に試す段。全段を使い切っていれば null。 */
export function currentRecordingStep(job: RecordingStepState): RecordingStep | null {
  return remainingRecordingSteps(job)[0] ?? null;
}

/**
 * ジョブ作成時（`POST /magic-links`）に`options.recordingSpeed`へ入れる速度。最初の段の速度で、
 * 実際に割り当てた段の速度は`Launch`が書き直す。ジョブページの推定に使う。
 */
export function initialRecordingSpeed(job: {
  game: GameId;
  experiment?: { step: RecordingStep };
}): RecordingSpeed {
  const first = recordingPlanOf(job)[0];
  return first ? recordingSpeedForStep(first) : NATIVE_RECORDING_SPEED;
}

/** ジョブの録画オプションから録画方式を読む（欠損・不正値は`realtime`）。 */
export function captureModeOf(options: { captureMode?: unknown } | undefined): CaptureMode {
  return options?.captureMode === "frameSync" ? "frameSync" : "realtime";
}

/** ジョブ作成時に`options.captureMode`へ入れる値（最初の段の録画方式。`initialRecordingSpeed()`と対）。 */
export function initialCaptureMode(job: {
  game: GameId;
  experiment?: { step: RecordingStep };
}): CaptureMode {
  return recordingPlanOf(job)[0]?.captureMode ?? "realtime";
}

/** 自宅ワーカーの段を持つタイトル（`home-worker/src/config.ts`の既定・拒否リスト）。 */
export const HOME_WORKER_GAME_IDS: readonly GameId[] = SUPPORTED_GAME_IDS.filter((game) =>
  recordingPlanFor(game).some((step) => step.kind === "home"),
);
