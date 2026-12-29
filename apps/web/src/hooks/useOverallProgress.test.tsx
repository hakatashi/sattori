import { describe, expect, it, afterEach, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { GetJobResponse, PhaseEstimate, ReplayInfo } from "@sattori/shared";
import { useOverallProgress } from "./useOverallProgress.ts";
import { OVERALL_PROGRESS_CAP_PERCENT } from "./jobProgressBudget.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const REPLAY_INFO: ReplayInfo = {
  game: "th11",
  player: "koyi",
  date: "01/18",
  character: "霊夢A",
  characterNameJa: null,
  characterNameEn: null,
  difficulty: "Lunatic",
  stage: null,
  score: 442469780,
  cleared: true,
  estimatedDurationSeconds: 800,
};

/** 合計1000秒。録画は尺800秒を400秒で録る。 */
const ESTIMATE: PhaseEstimate = {
  launching: 50,
  recordingStartup: 50,
  recording: 400,
  converting: 200,
  uploading: 300,
};

function buildJob(overrides: Partial<GetJobResponse> = {}): GetJobResponse {
  return {
    jobId: "job-1",
    game: "th11",
    status: "recording",
    downloadUrl: null,
    downloadUrl720p: null,
    downloadExpiresAt: null,
    error: null,
    errorCode: null,
    updatedAt: new Date().toISOString(),
    progress: 100,
    uploadTotalBytes: null,
    previewVideoUrl: null,
    previewImageUrl: null,
    posterImageUrl: null,
    replayInfo: REPLAY_INFO,
    recordingSpeed: 1,
    phaseEstimate: ESTIMATE,
    desyncDetected: null,
    timedOut: null,
    ...overrides,
  };
}

function Probe({ job, phaseProgressSeconds }: { job: GetJobResponse | null; phaseProgressSeconds: number | null }) {
  const overall = useOverallProgress(job, phaseProgressSeconds);
  return (
    <div>
      <span data-testid="percent">{overall.percent.toFixed(1)}</span>
      <span data-testid="remaining">{overall.remainingMinutes === null ? "null" : overall.remainingMinutes}</span>
      <span data-testid="retry">{String(overall.retrySuspected)}</span>
    </div>
  );
}

describe("useOverallProgress", () => {
  it("launching中、経過時間に応じてpercentが伸びる", () => {
    vi.useFakeTimers();
    const now = new Date("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(now);
    const job = buildJob({ status: "launching", progress: null, updatedAt: now.toISOString() });

    render(<Probe job={job} phaseProgressSeconds={null} />);
    expect(screen.getByTestId("percent").textContent).toBe("0.0");

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(Number(screen.getByTestId("percent").textContent)).toBeCloseTo(3, 0);
  });

  it("done到達時はpercentが100固定になる", () => {
    const job = buildJob({ status: "done", progress: null });
    render(<Probe job={job} phaseProgressSeconds={null} />);
    expect(screen.getByTestId("percent").textContent).toBe("100.0");
    expect(screen.getByTestId("remaining").textContent).toBe("null");
  });

  it("estimatedDurationSecondsがnullのジョブではremainingMinutesが常にnull", () => {
    const job = buildJob({ status: "recording", progress: 100, replayInfo: null });
    render(<Probe job={job} phaseProgressSeconds={100} />);
    expect(screen.getByTestId("remaining").textContent).toBe("null");
  });

  it("recordingからlaunchingへステータスが後退するとretrySuspectedがtrueになり、以後remainingMinutesが常にnullになる", () => {
    vi.useFakeTimers();
    const t0 = new Date("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(t0);
    const job1 = buildJob({ status: "recording", progress: 100, updatedAt: t0.toISOString() });

    const { rerender } = render(<Probe job={job1} phaseProgressSeconds={100} />);
    expect(screen.getByTestId("retry").textContent).toBe("false");
    expect(screen.getByTestId("remaining").textContent).not.toBe("null");

    // Step Functionsのリトライ: 3分後にstatusがlaunchingへ後退する(handleFailureはstatusを
    // 巻き戻さないため、DynamoDB上のstatusはrecordingのまま残った後に突然launchingへ戻る)。
    const t1 = new Date(t0.getTime() + 3 * 60_000);
    vi.setSystemTime(t1);
    const job2 = buildJob({ status: "launching", progress: null, updatedAt: t1.toISOString() });
    rerender(<Probe job={job2} phaseProgressSeconds={null} />);

    expect(screen.getByTestId("retry").textContent).toBe("true");
    expect(screen.getByTestId("remaining").textContent).toBe("null");

    // 後退後、通常通りlaunching→recordingへ進んでもsticky(true)のまま維持される。
    const t2 = new Date(t1.getTime() + 10_000);
    vi.setSystemTime(t2);
    const job3 = buildJob({ status: "recording", progress: 5, updatedAt: t2.toISOString() });
    rerender(<Probe job={job3} phaseProgressSeconds={5} />);
    expect(screen.getByTestId("retry").textContent).toBe("true");
    expect(screen.getByTestId("remaining").textContent).toBe("null");
  });

  it("同一フェーズに見積もりを大きく超えて留まり続けるとretrySuspectedがtrueになる", () => {
    vi.useFakeTimers();
    const now = new Date("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(now);
    const job = buildJob({ status: "launching", progress: null, updatedAt: now.toISOString() });

    const { rerender } = render(<Probe job={job} phaseProgressSeconds={null} />);
    expect(screen.getByTestId("retry").textContent).toBe("false");

    act(() => {
      vi.advanceTimersByTime(200 * 1000);
    });
    // ポーリング結果としてjobオブジェクト自体は変わらないまま経過時間だけが伸びるケース
    rerender(<Probe job={job} phaseProgressSeconds={null} />);
    expect(screen.getByTestId("retry").textContent).toBe("true");
  });

  it("変換からアップロードへ移っても、percentは後退せず残り時間も増えない（Issue #519）", () => {
    const converting = buildJob({ status: "converting", progress: 800 });
    const { rerender } = render(<Probe job={converting} phaseProgressSeconds={800} />);
    const percent = Number(screen.getByTestId("percent").textContent);
    const remaining = Number(screen.getByTestId("remaining").textContent);
    expect(percent).toBeCloseTo(70, 0);
    expect(remaining).toBe(5);

    const uploadTotalBytes = 5 * 1024 ** 3;
    rerender(
      <Probe
        job={buildJob({ status: "uploading", progress: 0, uploadTotalBytes })}
        phaseProgressSeconds={0}
      />,
    );
    expect(Number(screen.getByTestId("percent").textContent)).toBeGreaterThanOrEqual(percent);
    expect(Number(screen.getByTestId("remaining").textContent)).toBeLessThanOrEqual(remaining);
  });

  it("転送が終わっても、done未到達なら99%で止まる", () => {
    const job = buildJob({ status: "uploading", progress: 100, uploadTotalBytes: 100 });
    render(<Probe job={job} phaseProgressSeconds={100} />);
    expect(Number(screen.getByTestId("percent").textContent)).toBe(OVERALL_PROGRESS_CAP_PERCENT);
  });

  it("録画が見積もりより遅ければ、実測の速度で残り時間を延ばす（Issue #519）", () => {
    const t0 = Date.parse("2026-01-01T00:00:00.000Z");
    const sample = (seconds: number, progress: number) =>
      buildJob({ status: "recording", progress, updatedAt: new Date(t0 + seconds * 1000).toISOString() });
    vi.useFakeTimers();
    vi.setSystemTime(t0);
    const { rerender } = render(<Probe job={sample(0, 200)} phaseProgressSeconds={200} />);
    // 見積もりの速度(尺2秒/秒)なら、録画300秒 + 変換200秒 + アップロード300秒。
    expect(screen.getByTestId("remaining").textContent).toBe("14");

    // 200秒で尺200秒ぶん = 見積もりの半分の速さ。残り400秒 + 500秒。
    vi.setSystemTime(t0 + 200_000);
    rerender(<Probe job={sample(200, 400)} phaseProgressSeconds={400} />);
    expect(screen.getByTestId("remaining").textContent).toBe("15");
  });

  it("進捗以外の更新でupdatedAtだけが進んでも、実測の速度は変わらない", () => {
    const t0 = Date.parse("2026-01-01T00:00:00.000Z");
    const sample = (seconds: number, progress: number) =>
      buildJob({ status: "converting", progress, updatedAt: new Date(t0 + seconds * 1000).toISOString() });
    vi.useFakeTimers();
    vi.setSystemTime(t0);
    const { rerender } = render(<Probe job={sample(0, 0)} phaseProgressSeconds={0} />);
    rerender(<Probe job={sample(100, 400)} phaseProgressSeconds={400} />);
    const before = screen.getByTestId("remaining").textContent;
    rerender(<Probe job={sample(150, 400)} phaseProgressSeconds={400} />);
    expect(screen.getByTestId("remaining").textContent).toBe(before);
  });

  it("converting中に実進捗が進んでいるだけではretrySuspectedにならない(進捗値とwall-clock経過時間の単位混同の回帰防止)", () => {
    // 進捗(尺の秒数)と、フェーズに入ってからの実時間を取り違えないこと。
    const job = buildJob({ status: "converting", progress: 700, updatedAt: new Date().toISOString() });
    render(<Probe job={job} phaseProgressSeconds={700} />);
    expect(screen.getByTestId("retry").textContent).toBe("false");
  });

  it("failedはSTATUS_STEP後退検知の対象から除外される", () => {
    vi.useFakeTimers();
    const t0 = new Date("2026-01-01T00:00:00.000Z");
    vi.setSystemTime(t0);
    const job1 = buildJob({ status: "converting", progress: 700, updatedAt: t0.toISOString() });
    const { rerender } = render(<Probe job={job1} phaseProgressSeconds={700} />);

    const t1 = new Date(t0.getTime() + 1000);
    vi.setSystemTime(t1);
    const job2 = buildJob({ status: "failed", progress: 700, updatedAt: t1.toISOString() });
    rerender(<Probe job={job2} phaseProgressSeconds={700} />);
    expect(screen.getByTestId("retry").textContent).toBe("false");
  });

  it("jobがnullなら中立値を返す", () => {
    render(<Probe job={null} phaseProgressSeconds={null} />);
    expect(screen.getByTestId("percent").textContent).toBe("0.0");
    expect(screen.getByTestId("remaining").textContent).toBe("null");
    expect(screen.getByTestId("retry").textContent).toBe("false");
  });
});
