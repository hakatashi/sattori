import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { GetJobResponse, ReplayInfo } from "@sattori/shared";
import { JobProgressView } from "./JobProgress.tsx";

describe("JobProgressView の初回ロード中表示", () => {
  it("jobが未取得の間はステータス別の文言（pending/queued等）を表示しない", () => {
    render(<JobProgressView job={null} loadError={null} />);

    expect(screen.getByText("読み込み中…")).toBeTruthy();
    expect(screen.queryByText("録画の準備をしています")).toBeNull();
    expect(screen.queryByText("録画の順番を待っています")).toBeNull();
  });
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
  estimatedDurationSeconds: 847,
};

function buildDoneJob(overrides: Partial<GetJobResponse> = {}): GetJobResponse {
  return {
    jobId: "job-1",
    game: "th11",
    status: "done",
    // API側(getJob.ts)が response-content-disposition クエリ付きで組み立てて返す
    // 想定のURL。ブラウザ標準のダウンロード機構を使わせるため、フロントは
    // このURLへの単純な<a>リンクを描画するだけでよい（filenameを自前で組み立てない）。
    downloadUrl: "https://media.example/original.mp4?response-content-disposition=attachment%3B...",
    downloadUrl720p: "https://media.example/720p.mp4?response-content-disposition=attachment%3B...",
    downloadExpiresAt: "2026-07-25T00:00:00.000Z",
    error: null,
    errorCode: null,
    updatedAt: new Date().toISOString(),
    progress: null,
    uploadTotalBytes: null,
    previewVideoUrl: null,
    previewImageUrl: null,
    posterImageUrl: null,
    replayInfo: REPLAY_INFO,
    recordingSpeed: 1,
    desyncDetected: null,
    timedOut: null,
    queuePosition: null,
    queueEstimatedWaitSeconds: null,
    ...overrides,
  };
}

describe("JobProgressView のダウンロード", () => {
  it("「動画をダウンロード」は720p版のダウンロードURLへのリンクになる", () => {
    render(<JobProgressView job={buildDoneJob()} loadError={null} />);

    const link = screen.getByText("動画をダウンロード") as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.href).toBe(buildDoneJob().downloadUrl720p);
    expect(link.hasAttribute("download")).toBe(true);
  });

  it("「変換前の動画をダウンロード」は元解像度版のダウンロードURLへのリンクになる", () => {
    render(<JobProgressView job={buildDoneJob()} loadError={null} />);

    const link = screen.getByText("変換前の動画をダウンロード") as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.href).toBe(buildDoneJob().downloadUrl);
    expect(link.hasAttribute("download")).toBe(true);
  });

  it("出力が1本のジョブは downloadUrl へフォールバックし、副次リンクを出さない", () => {
    // Issue #494より前に完了したth06nc・倍速録画などのジョブは、出力が配信版の1本しか無い。
    // このときAPIは downloadUrl720p を null で返し、downloadUrl が本命になる。
    render(
      <JobProgressView job={buildDoneJob({ downloadUrl720p: null })} loadError={null} />,
    );

    const link = screen.getByText("動画をダウンロード") as HTMLAnchorElement;
    expect(link.href).toBe(buildDoneJob().downloadUrl);
    expect(screen.queryByText("変換前の動画をダウンロード")).toBeNull();
    expect(screen.queryByText(/録画したままのデータです/)).toBeNull();
  });

  it("変換前の動画には前後に余分な場面が入ることを説明する(Issue #494)", () => {
    render(<JobProgressView job={buildDoneJob()} loadError={null} />);

    expect(screen.getByText(/録画したままのデータです/)).toBeTruthy();
    expect(screen.queryByText(/倍速の早送りになっています/)).toBeNull();
  });

  it("倍速録画のジョブでは、変換前の動画が早送りであることも説明する(Issue #494)", () => {
    render(<JobProgressView job={buildDoneJob({ recordingSpeed: 3 })} loadError={null} />);

    expect(screen.getByText(/3倍速の早送りになっています/)).toBeTruthy();
  });

  it("downloadExpiresAtがあればダウンロード期限が表示される", () => {
    render(<JobProgressView job={buildDoneJob()} loadError={null} />);

    expect(screen.getByText(/までダウンロードできます/)).toBeTruthy();
  });

  it("downloadExpiresAtが無ければダウンロード期限は表示されない", () => {
    render(<JobProgressView job={buildDoneJob({ downloadExpiresAt: null })} loadError={null} />);

    expect(screen.queryByText(/までダウンロードできます/)).toBeNull();
  });
});

describe("JobProgressView の録画速度の表示（Issue #288・#317）", () => {
  it("録画中は最終的な録画速度だけを表示する", () => {
    render(<JobProgressView job={buildRecordingJob({ recordingSpeed: 2 })} loadError={null} />);

    expect(screen.getByText(/2倍速で録画しています/)).toBeTruthy();
  });

  it("等倍なら表示しない", () => {
    render(<JobProgressView job={buildRecordingJob({ recordingSpeed: 1 })} loadError={null} />);
    expect(screen.queryByText(/倍速で録画しています/)).toBeNull();
  });

  it("完了後は表示しない", () => {
    render(<JobProgressView job={buildDoneJob({ recordingSpeed: 2 })} loadError={null} />);
    expect(screen.queryByText(/倍速で録画しています/)).toBeNull();
  });
});

describe("JobProgressView のリプレイずれ注意書き（Issue #103）", () => {
  it("desyncDetected:true のジョブは注意書きを表示する", () => {
    render(<JobProgressView job={buildDoneJob({ desyncDetected: true })} loadError={null} />);

    expect(
      screen.getByText(
        "録画終了時のスコアが記録されたスコアと一致しませんでした。リプレイずれが発生した可能性があります。",
      ),
    ).toBeTruthy();
  });

  it("2行目にリプレイずれの説明文を表示する", () => {
    render(<JobProgressView job={buildDoneJob({ desyncDetected: true })} loadError={null} />);

    expect(
      screen.getByText(/録画をやり直しても同じ結果になります/),
    ).toBeTruthy();
  });

  it("警告マークのアイコンを表示する", () => {
    const { container } = render(
      <JobProgressView job={buildDoneJob({ desyncDetected: true })} loadError={null} />,
    );

    expect(container.querySelector("ion-icon")).toBeTruthy();
  });

  it("desyncDetected:false（一致）では注意書きを表示しない", () => {
    render(<JobProgressView job={buildDoneJob({ desyncDetected: false })} loadError={null} />);

    expect(
      screen.queryByText(/リプレイずれが発生した可能性があります/),
    ).toBeNull();
  });

  it("desyncDetected:null（未検証）では注意書きを表示しない", () => {
    render(<JobProgressView job={buildDoneJob({ desyncDetected: null })} loadError={null} />);

    expect(
      screen.queryByText(/リプレイずれが発生した可能性があります/),
    ).toBeNull();
  });
});

describe("JobProgressView のタイムアウト打ち切り注意書き（Issue #161）", () => {
  it("timedOut:true のジョブは注意書きを表示する", () => {
    render(<JobProgressView job={buildDoneJob({ timedOut: true })} loadError={null} />);

    expect(
      screen.getByText(/録画時間の上限に達したため打ち切られました/),
    ).toBeTruthy();
  });

  it("timedOut:false（正常終了）では注意書きを表示しない", () => {
    render(<JobProgressView job={buildDoneJob({ timedOut: false })} loadError={null} />);

    expect(
      screen.queryByText(/録画時間の上限に達したため打ち切られました/),
    ).toBeNull();
  });

  it("timedOut:null（旧ジョブ等）では注意書きを表示しない", () => {
    render(<JobProgressView job={buildDoneJob({ timedOut: null })} loadError={null} />);

    expect(
      screen.queryByText(/録画時間の上限に達したため打ち切られました/),
    ).toBeNull();
  });

  it("timedOutとdesyncDetectedが同時にtrueのときは2つの注意書きを並べて表示する", () => {
    render(
      <JobProgressView
        job={buildDoneJob({ timedOut: true, desyncDetected: true })}
        loadError={null}
      />,
    );

    expect(
      screen.getByText(/録画時間の上限に達したため打ち切られました/),
    ).toBeTruthy();
    expect(
      screen.getByText(/リプレイずれが発生した可能性があります/),
    ).toBeTruthy();
  });
});

describe("JobProgressView のGPU録画の待ち行列表示（Issue #270）", () => {
  it("queued かつ queuePosition があれば順位・推定待ち時間を表示する", () => {
    render(
      <JobProgressView
        job={buildDoneJob({ status: "queued", queuePosition: 3, queueEstimatedWaitSeconds: 45 * 60 })}
        loadError={null}
      />,
    );

    expect(screen.getByText(/現在3番目です/)).toBeTruthy();
    expect(screen.getByText(/あと約45分/)).toBeTruthy();
  });

  it("待ち行列の表示中は録画パイプラインの残り時間を出さない(待ち時間と矛盾して見えるため)", () => {
    render(
      <JobProgressView
        job={buildDoneJob({ status: "queued", queuePosition: 3, queueEstimatedWaitSeconds: 45 * 60 })}
        loadError={null}
      />,
    );

    expect(screen.queryByText(/^残り約/)).toBeNull();
  });

  it("待ち行列を経ない通常のqueuedでは全体の残り時間を表示する", () => {
    render(
      <JobProgressView job={buildDoneJob({ status: "queued", queuePosition: null })} loadError={null} />,
    );

    expect(screen.getByText(/^残り約/)).toBeTruthy();
  });

  it("queueEstimatedWaitSecondsがnullなら推定待ち時間は表示しない", () => {
    render(
      <JobProgressView
        job={buildDoneJob({ status: "queued", queuePosition: 1, queueEstimatedWaitSeconds: null })}
        loadError={null}
      />,
    );

    expect(screen.getByText(/現在1番目です/)).toBeTruthy();
    expect(screen.queryByText(/あと約/)).toBeNull();
  });

  it("queuePositionがnull(非GPUタイトル・旧ジョブ等)なら何も表示しない", () => {
    render(
      <JobProgressView job={buildDoneJob({ status: "queued", queuePosition: null })} loadError={null} />,
    );

    expect(screen.queryByText(/番目です/)).toBeNull();
  });

  it("queued以外のステータスでは順位表示を出さない(表示しても値の意味が無い)", () => {
    render(
      <JobProgressView
        job={buildDoneJob({ status: "recording", queuePosition: 2, progress: 10 })}
        loadError={null}
      />,
    );

    expect(screen.queryByText(/番目です/)).toBeNull();
  });
});

describe("JobProgressView のプレビュー再生（Issue #71）", () => {
  it("完了ジョブはpreviewVideoUrlを<video>で再生できる", () => {
    render(
      <JobProgressView
        job={buildDoneJob({
          previewVideoUrl: "https://media.example/720p.mp4",
          previewImageUrl: "https://media.example/preview.jpg",
        })}
        loadError={null}
      />,
    );

    const video = screen.getByLabelText("録画した動画のプレビュー") as HTMLVideoElement;
    expect(video.tagName).toBe("VIDEO");
    expect(video.getAttribute("src")).toBe("https://media.example/720p.mp4");
    expect(video.poster).toBe("https://media.example/preview.jpg");
    expect(video.controls).toBe(true);
  });

  it("posterImageUrlがあればpreviewImageUrlより優先してposterに使う(Issue #171)", () => {
    render(
      <JobProgressView
        job={buildDoneJob({
          previewVideoUrl: "https://media.example/720p.mp4",
          previewImageUrl: "https://media.example/preview.jpg",
          posterImageUrl: "https://media.example/poster.jpg",
        })}
        loadError={null}
      />,
    );

    const video = screen.getByLabelText("録画した動画のプレビュー") as HTMLVideoElement;
    expect(video.poster).toBe("https://media.example/poster.jpg");
  });

  it("posterImageUrlが無ければpreviewImageUrlへフォールバックする", () => {
    render(
      <JobProgressView
        job={buildDoneJob({
          previewVideoUrl: "https://media.example/720p.mp4",
          previewImageUrl: "https://media.example/preview.jpg",
          posterImageUrl: null,
        })}
        loadError={null}
      />,
    );

    const video = screen.getByLabelText("録画した動画のプレビュー") as HTMLVideoElement;
    expect(video.poster).toBe("https://media.example/preview.jpg");
  });

  it("プレビューは preload=\"none\" で、再生ボタンを押すまで動画を取得しない", () => {
    // CloudFrontの配信量を増やさないための要（`docs/aws-region-cost-analysis.md` §6）。
    // 既定値(metadata)へ退行すると、ページを開いただけで全ジョブぶんの取得が走る。
    render(
      <JobProgressView
        job={buildDoneJob({ previewVideoUrl: "https://media.example/720p.mp4" })}
        loadError={null}
      />,
    );

    const video = screen.getByLabelText("録画した動画のプレビュー") as HTMLVideoElement;
    expect(video.getAttribute("preload")).toBe("none");
    expect(video.hasAttribute("autoplay")).toBe(false);
  });

  it("previewVideoUrlが無ければプレビューを表示しない", () => {
    render(<JobProgressView job={buildDoneJob()} loadError={null} />);

    expect(screen.queryByLabelText("録画した動画のプレビュー")).toBeNull();
  });

  it("完了していないジョブではプレビューを表示しない", () => {
    render(
      <JobProgressView
        job={buildDoneJob({ status: "converting", previewVideoUrl: "https://media.example/720p.mp4" })}
        loadError={null}
      />,
    );

    expect(screen.queryByLabelText("録画した動画のプレビュー")).toBeNull();
  });
});

function buildRecordingJob(overrides: Partial<GetJobResponse> = {}): GetJobResponse {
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
    desyncDetected: null,
    timedOut: null,
    queuePosition: null,
    queueEstimatedWaitSeconds: null,
    ...overrides,
  };
}

describe("JobProgressView の全体進捗バー", () => {
  it("recording中は全体進捗バーと「残り約○分」が表示される", () => {
    render(<JobProgressView job={buildRecordingJob()} loadError={null} />);

    const bar = screen.getByRole("progressbar", { name: "全体の進捗" });
    expect(bar).toBeTruthy();
    expect(screen.getByText(/残り約\d+分/)).toBeTruthy();
  });

  it("replayInfoのestimatedDurationSecondsが無い場合は「残り約」テキストが出ない", () => {
    render(
      <JobProgressView job={buildRecordingJob({ replayInfo: null })} loadError={null} />,
    );

    expect(screen.getByRole("progressbar", { name: "全体の進捗" })).toBeTruthy();
    expect(screen.queryByText(/残り約\d+分/)).toBeNull();
  });

  it("failedでは全体進捗バーが表示されない", () => {
    render(
      <JobProgressView
        job={buildRecordingJob({ status: "failed", error: "失敗しました" })}
        loadError={null}
      />,
    );

    expect(screen.queryByRole("progressbar", { name: "全体の進捗" })).toBeNull();
  });

  it("doneでは全体進捗バーが100%表示になる", () => {
    render(<JobProgressView job={buildDoneJob()} loadError={null} />);

    const bar = screen.getByRole("progressbar", { name: "全体の進捗" });
    expect(bar.getAttribute("aria-valuenow")).toBe("100");
    expect(screen.getByText("100%")).toBeTruthy();
  });
});

describe("JobProgressView のアップロード中表示（Issue #202）", () => {
  it("uploading中はステータス文言「動画をアップロードしています」を表示する", () => {
    render(<JobProgressView job={buildRecordingJob({ status: "uploading", progress: null })} loadError={null} />);

    expect(screen.getByText("動画をアップロードしています")).toBeTruthy();
  });

  it("uploading中は全体進捗バーを引き続き表示する（failedではないため）", () => {
    render(<JobProgressView job={buildRecordingJob({ status: "uploading", progress: null })} loadError={null} />);

    expect(screen.getByRole("progressbar", { name: "全体の進捗" })).toBeTruthy();
  });

  it("uploadTotalBytesがあれば転送済み/合計バイト数をMiB/GiB表示する(Issue #202フォローアップ)", () => {
    // 表示値はポーリング遅延を補うバッファ分だけサーバー値より手前から始まる
    // (useEstimatedProgress.ts、recording/convertingと共通の挙動)ため、
    // 「/ 850 MiB」という分母側の表記だけを厳密に検証する。
    render(
      <JobProgressView
        job={buildRecordingJob({
          status: "uploading",
          progress: 320 * 1024 * 1024,
          uploadTotalBytes: 850 * 1024 * 1024,
        })}
        loadError={null}
      />,
    );

    expect(screen.getByText(/^\d+ MiB \/ 850 MiB$/)).toBeTruthy();
  });

  it("uploadTotalBytesが無い旧ジョブは転送済みバイト数のみ表示する", () => {
    render(
      <JobProgressView
        job={buildRecordingJob({
          status: "uploading",
          progress: 120 * 1024 * 1024,
          uploadTotalBytes: null,
        })}
        loadError={null}
      />,
    );

    expect(screen.getByText(/^\d+ MiB アップロード済み$/)).toBeTruthy();
  });
});

describe("JobProgressView のエラー表示", () => {
  it("errorCodeがあれば翻訳キー（errors.<code>）経由の文言を表示する", () => {
    render(
      <JobProgressView
        job={buildRecordingJob({
          status: "failed",
          error: "録画に複数回失敗しました。時間をおいて再試行してください",
          errorCode: "retries_exhausted",
        })}
        loadError={null}
      />,
    );

    expect(
      screen.getByText("録画に複数回失敗しました。時間をおいて再試行してください"),
    ).toBeTruthy();
  });

  it("errorCodeが無い旧ジョブでは error の生文言をそのまま表示する", () => {
    render(
      <JobProgressView
        job={buildRecordingJob({ status: "failed", error: "失敗しました", errorCode: null })}
        loadError={null}
      />,
    );

    expect(screen.getByText("失敗しました")).toBeTruthy();
  });

  it("errorもerrorCodeも無ければ汎用エラー文言を表示する", () => {
    render(
      <JobProgressView
        job={buildRecordingJob({ status: "failed", error: null, errorCode: null })}
        loadError={null}
      />,
    );

    expect(screen.getByText("録画中に問題が発生しました。もう一度お試しください。")).toBeTruthy();
  });
});
