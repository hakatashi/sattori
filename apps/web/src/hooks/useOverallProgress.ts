import { useEffect, useRef, useState } from "react";
import type { GetJobResponse, JobStatus } from "@sattori/shared";
import {
  computeOverallPercent,
  computeRemainingSeconds,
  contentSecondsOf,
  isPhaseOverrun,
  phaseBudgetSeconds,
  phaseEstimateOf,
  toRemainingMinutes,
  type ObservedRate,
  type PhasePosition,
} from "./jobProgressBudget.ts";

/** JobProgress.tsx の STATUS_STEP と同じ丸め（全体進捗のフェーズ後退検知に使う）。 */
const STATUS_STEP: Record<JobStatus, number> = {
  pending: 0,
  queued: 0,
  launching: 1,
  recording: 2,
  converting: 3,
  uploading: 4,
  done: 5,
  failed: 5,
};

const TICK_INTERVAL_MS = 250;

export interface OverallProgress {
  /** 0-100。failed時は呼び出し側で使わない想定。 */
  percent: number;
  /** 残り分数(切り上げ)。不明・リトライ疑い・estimatedDurationSeconds無しなら null。 */
  remainingMinutes: number | null;
  /** STATUS_STEP後退 or 見積もりの大幅超過を検知した場合 true。 */
  retrySuspected: boolean;
}

interface PhaseStartSample {
  jobId: string;
  status: JobStatus;
  startAtMs: number;
}

interface MaxStepSample {
  jobId: string;
  maxStep: number;
}

interface RetrySuspectedSample {
  jobId: string;
  suspected: boolean;
}

/**
 * 実測の速度の材料。`updatedAt`と`progress`の組（サーバーの時刻）だけを使い、画面の補間値は使わない。
 * ページを開いてから届いた2点の差で測るので、フェーズの途中で開いても正しく測れる。
 */
interface RateSample {
  jobId: string;
  status: JobStatus;
  firstProgress: number;
  firstAtMs: number;
  lastProgress: number;
  lastAtMs: number;
}

function observedRateOf(sample: RateSample | null, job: GetJobResponse): ObservedRate | null {
  if (!sample || sample.jobId !== job.jobId || sample.status !== job.status) {
    return null;
  }
  const observedSeconds = (sample.lastAtMs - sample.firstAtMs) / 1000;
  const units = sample.lastProgress - sample.firstProgress;
  return observedSeconds > 0 && units > 0
    ? { secondsPerUnit: observedSeconds / units, observedSeconds }
    : null;
}

/**
 * pending〜doneまでの全体進捗(%)と、残り時間(分)を計算する
 * （計算は`jobProgressBudget.ts`）。
 * サーバーはStep Functionsのattempt番号(何回目の試行か)を一切露出しないため、リトライが
 * 起きたかどうかは正確には分からない。そのため、以下2つの間接シグナルのいずれかを
 * 「リトライが起きた可能性が高い」とみなし、その場合はETA(残り分数)を隠して呼び出し側で
 * 代替メッセージに切り替えられるようにする（誤検知・見逃しがあり得る前提の設計）。
 *   A. 同一ジョブ内でSTATUS_STEPが後退した(例: recording→launching。Step Functionsの
 *      リトライはDynamoDBのstatusを巻き戻さずクラッシュ時点のまま残すため、3分の待機を
 *      経て突然前のフェーズに戻ったように見える)。
 *   B. 現フェーズに入ってからの実経過時間(wall-clock、job.updatedAtがフェーズ遷移時点を示す
 *      ことを利用して計測)が、そのフェーズの見積もりを大きく超えた(`isPhaseOverrun()`)。
 */
export function useOverallProgress(
  job: GetJobResponse | null,
  phaseProgressSeconds: number | null,
): OverallProgress {
  const [now, setNow] = useState(() => Date.now());
  const phaseStartRef = useRef<PhaseStartSample | null>(null);
  const prevStatusRef = useRef<{ jobId: string; status: JobStatus } | null>(null);
  const rateSampleRef = useRef<RateSample | null>(null);
  const maxStepRef = useRef<MaxStepSample | null>(null);
  const retrySuspectedRef = useRef<RetrySuspectedSample | null>(null);

  useEffect(() => {
    if (!job) {
      return;
    }

    const prev = prevStatusRef.current;
    const isNewJob = !prev || prev.jobId !== job.jobId;
    const enteredNewPhase = isNewJob || prev.status !== job.status;

    if (isNewJob) {
      maxStepRef.current = { jobId: job.jobId, maxStep: STATUS_STEP[job.status] };
      retrySuspectedRef.current = { jobId: job.jobId, suspected: false };
    }

    if (enteredNewPhase) {
      phaseStartRef.current = {
        jobId: job.jobId,
        status: job.status,
        startAtMs: Date.parse(job.updatedAt),
      };
    }

    if (!isNewJob && job.status !== "failed") {
      const step = STATUS_STEP[job.status];
      const maxStep = maxStepRef.current;
      if (maxStep && maxStep.jobId === job.jobId) {
        if (step < maxStep.maxStep) {
          retrySuspectedRef.current = { jobId: job.jobId, suspected: true };
        }
        maxStep.maxStep = Math.max(maxStep.maxStep, step);
      }
    }

    prevStatusRef.current = { jobId: job.jobId, status: job.status };

    // 録画の進捗0は起動待ちで、再生はまだ始まっていない。混ぜると速度を遅く見積もる。
    if (job.progress !== null && (job.status !== "recording" || job.progress > 0)) {
      const atMs = Date.parse(job.updatedAt);
      const sample = rateSampleRef.current;
      if (
        !sample ||
        sample.jobId !== job.jobId ||
        sample.status !== job.status ||
        job.progress < sample.lastProgress
      ) {
        rateSampleRef.current = {
          jobId: job.jobId,
          status: job.status,
          firstProgress: job.progress,
          firstAtMs: atMs,
          lastProgress: job.progress,
          lastAtMs: atMs,
        };
      } else if (job.progress > sample.lastProgress) {
        // `updatedAt`は進捗以外の更新でも進むので、進捗が増えたときだけ記録する。
        sample.lastProgress = job.progress;
        sample.lastAtMs = atMs;
      }
    }

    // retrySuspectedRef/phaseStartRefはrefのミューテーションのため、それ自体は再レンダーを
    // 起こさない。ここで明示的に状態を更新し、このeffect内での判定結果が同じコミット内で
    // 即座に描画へ反映されるようにする(activeの値がフェーズ遷移前後で変化しない場合、後段の
    // ティック用effectだけには頼れないため)。
    setNow(Date.now());
  }, [job?.jobId, job?.status, job?.progress, job?.updatedAt]);

  // done/failed(終端状態)以外は、フェーズ開始からの実経過時間を追跡し続ける必要があるため
  // 常にティックさせる(launchingはprogressシグナルが無くこれが唯一の情報源、
  // recording/convertingはリトライ疑い判定Bの計測にも使うため)。
  const active = job !== null && job.status !== "done" && job.status !== "failed";

  useEffect(() => {
    if (!active) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active]);

  if (!job) {
    return { percent: 0, remainingMinutes: null, retrySuspected: false };
  }

  const estimate = phaseEstimateOf(job);
  const phaseStart = phaseStartRef.current;
  const phaseElapsedSeconds =
    phaseStart && phaseStart.jobId === job.jobId && phaseStart.status === job.status
      ? Math.max(0, (now - phaseStart.startAtMs) / 1000)
      : 0;

  const position: PhasePosition = {
    status: job.status,
    elapsedSeconds: phaseElapsedSeconds,
    progress: phaseProgressSeconds,
    total: job.status === "uploading" ? job.uploadTotalBytes : contentSecondsOf(job),
  };
  const percent = computeOverallPercent(estimate, position);

  const stickyRetrySuspected =
    retrySuspectedRef.current?.jobId === job.jobId && retrySuspectedRef.current.suspected;
  const retrySuspected =
    stickyRetrySuspected || isPhaseOverrun(phaseBudgetSeconds(job.status, estimate), phaseElapsedSeconds);

  // 尺が不明なジョブは仮の目盛りでバーを描いているので、残り時間は主張しない。
  const hasReliableEstimate = typeof job.replayInfo?.estimatedDurationSeconds === "number";
  const remainingMinutes =
    !active || retrySuspected || !hasReliableEstimate
      ? null
      : toRemainingMinutes(
          computeRemainingSeconds(estimate, position, observedRateOf(rateSampleRef.current, job)),
        );

  return { percent, remainingMinutes, retrySuspected };
}
