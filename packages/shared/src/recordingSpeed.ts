/**
 * 旧レコードの録画速度（Issue #288、倍速録画）の読み取りと、録画の所要時間の見積もり。
 *
 * かつてはゲームを内部的にN倍速で動かして録画し、後処理で等倍へ戻していた（倍速録画）。録画をフレーム同期へ
 * 一本化して廃止した（`docs/decisions/0098`・`0099`）ので、**新しいジョブは`recordingSpeed`を持たず、
 * 録画の段（`recordingPlan.ts`）にも速度は無い**。倍速で録った過去のジョブの表示のために、型と読み取りだけを
 * 残している。さらに前に廃止した低速録画（`docs/decisions/0064`）の1未満の値は等倍へ丸める。
 */

/** 旧レコードの録画速度が取りうる値。 */
export const RECORDING_SPEEDS = [1, 2, 3, 4] as const;

export type RecordingSpeed = (typeof RECORDING_SPEEDS)[number];

/** 等倍。`RecordingOptions.recordingSpeed` が無いジョブもこれとみなす。 */
export const NATIVE_RECORDING_SPEED: RecordingSpeed = 1;

export function isRecordingSpeed(value: unknown): value is RecordingSpeed {
  return typeof value === "number" && (RECORDING_SPEEDS as readonly number[]).includes(value);
}

/** ジョブレコードの値を録画速度へ正規化する。不正値（廃止した低速録画の値を含む）は等倍。 */
export function normalizeRecordingSpeed(value: unknown): RecordingSpeed {
  return isRecordingSpeed(value) ? value : NATIVE_RECORDING_SPEED;
}

/** ジョブの録画オプションから録画速度を読む（欠損・不正値は等倍）。 */
export function recordingSpeedOf(options: { recordingSpeed?: unknown } | undefined): RecordingSpeed {
  return normalizeRecordingSpeed(options?.recordingSpeed);
}
