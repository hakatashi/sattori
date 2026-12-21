import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ReplayInfo } from "@sattori/shared";
import i18n from "../i18n/i18n.ts";
import { formatDuration, formatThprac, ReplayPreview } from "./ReplayPreview.tsx";

const t = i18n.t.bind(i18n);

const SAMPLE_REPLAY_INFO: ReplayInfo = {
  game: "th07",
  player: "koyi",
  date: "01/18",
  character: "MarisaA",
  characterNameJa: null,
  characterNameEn: null,
  difficulty: "Extra",
  stage: null,
  score: 303766040,
  cleared: true,
  estimatedDurationSeconds: 847,
};

describe("ReplayPreview", () => {
  it("status=ready で解析結果の主要項目を表示する", () => {
    render(<ReplayPreview status="ready" info={SAMPLE_REPLAY_INFO} />);
    expect(screen.getByText("東方妖々夢 ～ Perfect Cherry Blossom.")).toBeTruthy();
    expect(screen.getByText("MarisaA")).toBeTruthy();
    expect(screen.getByText("Extra")).toBeTruthy();
    expect(screen.getByText("303,766,040")).toBeTruthy();
    expect(screen.getByText("01/18")).toBeTruthy();
    expect(screen.getByText("クリア", { selector: "dd" })).toBeTruthy();
    expect(screen.getByText("14分07秒")).toBeTruthy();
  });

  it("thpracの設定がリプレイにあれば、そのバージョンを表示する", () => {
    const thprac = { version: "2.3.1.1", mode: 0, stage: null, section: null, phase: null };
    render(<ReplayPreview status="ready" info={{ ...SAMPLE_REPLAY_INFO, thprac }} />);
    expect(screen.getByText("拡張パッチ", { selector: "dt" })).toBeTruthy();
    expect(screen.getByText("thprac 2.3.1.1", { selector: "dd" })).toBeTruthy();
  });

  it("thpracの設定が無いリプレイでは表示しない", () => {
    render(<ReplayPreview status="ready" info={{ ...SAMPLE_REPLAY_INFO, thprac: null }} />);
    expect(screen.queryByText(/thprac/)).toBeNull();
  });

  it("status=empty ではファイル未選択のプレースホルダーを表示する", () => {
    render(<ReplayPreview status="empty" />);
    expect(screen.getByText("まずはリプレイファイルを選択してください")).toBeTruthy();
  });

  it("status=loading ではスピナーとラベルを表示する", () => {
    render(<ReplayPreview status="loading" label="リプレイを解析しています…" />);
    expect(screen.getByRole("status", { name: "読み込み中" })).toBeTruthy();
    expect(screen.getByText("リプレイを解析しています…")).toBeTruthy();
  });
});

describe("formatDuration", () => {
  it("秒数を「◯分◯◯秒」に変換する", () => {
    expect(formatDuration(847, t)).toBe("14分07秒");
    expect(formatDuration(60, t)).toBe("1分00秒");
    expect(formatDuration(5, t)).toBe("0分05秒");
  });

  it("null は「不明」を返す", () => {
    expect(formatDuration(null, t)).toBe("不明");
  });
});

describe("formatThprac", () => {
  it("バージョンが読めなければ「thprac」だけにする", () => {
    expect(formatThprac({ version: null, mode: 1, stage: null, section: null, phase: null })).toBe("thprac");
  });
});
