import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { GameInfoPage } from "./GameInfoPage.tsx";

describe("GameInfoPage", () => {
  it("対応7タイトルのバージョン情報を表示する", () => {
    render(<GameInfoPage />);

    expect(screen.getByText("東方紅魔郷 ～ the Embodiment of Scarlet Devil.")).toBeTruthy();
    expect(
      screen.getByText("東方紅魔郷: New Classic ～ the Embodiment of Scarlet Devil."),
    ).toBeTruthy();
    expect(screen.getByText("東方妖々夢 ～ Perfect Cherry Blossom.")).toBeTruthy();
    expect(screen.getByText("東方永夜抄 ～ Imperishable Night.")).toBeTruthy();
    expect(screen.getByText("東方風神録 ～ Mountain of Faith.")).toBeTruthy();
    expect(screen.getByText("東方地霊殿 ～ Subterranean Animism.")).toBeTruthy();
    expect(screen.getByText("東方星蓮船 ～ Undefined Fantastic Object.")).toBeTruthy();
    expect(screen.getByText("東方神霊廟 ～ Ten Desires.")).toBeTruthy();
    expect(screen.getByText("東方輝針城 ～ Double Dealing Character.")).toBeTruthy();
    expect(screen.getByText("東方天空璋 ～ Hidden Star in Four Seasons.")).toBeTruthy();
    expect(screen.getByText("東方鬼形獣 ～ Wily Beast and Weakest Creature.")).toBeTruthy();
    expect(screen.getByText("東方虹龍洞 ～ Unconnected Marketeers.")).toBeTruthy();
    expect(screen.getByText("東方錦上京 ～ Fossilized Wonders.")).toBeTruthy();
    // th13とth20がどちらもver 1.00c。
    expect(screen.getAllByText("ver 1.00c")).toHaveLength(2);
    expect(screen.getByText("ver 1.0.8")).toBeTruthy();
    expect(screen.getAllByText("vpatch rev4 適用済み")).toHaveLength(3);
    expect(screen.getByText("vpatch rev7 適用済み")).toBeTruthy();
    expect(screen.getByText("桜点表示バグ修正適用済み (BugFixCherry = 1)")).toBeTruthy();
    expect(
      screen.getByText("魔理沙Bのショット威力バグ修正オプションが利用可能 (BugFixTh10Power3)"),
    ).toBeTruthy();
    expect(screen.getByText("スコア21億でのオーバーフローバグ修正適用済み")).toBeTruthy();
    expect(
      screen.getByText(
        "スコアのカンスト（99億9999万9990点）解除パッチ適用済み (WBaWC score cap mod by 32th System)",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "スコアのカンスト（99億9999万9990点）解除パッチ適用済み (Unconnected Marketeers - Counterstop Removal Patch by 32th System)",
      ),
    ).toBeTruthy();
  });

  it("th18・th20・th128にthpracの適用バージョンを表示する(適用理由はタイトルごとに異なる)", () => {
    // ワーカーがゲーム起動直後にアタッチしているthprac（Issue #105）。
    // worker/games/ の th18・th20・th128 に同梱している thprac.v2.3.1.1.exe と
    // 一致させること。th18・th20はデシンク軽減が目的だが、th128はリプレイ選択直後の
    // フリーズ回避が目的で理由が異なる(worker/docs/titles/th128.md)ため、
    // 表示文言もタイトルごとに分ける。
    render(<GameInfoPage />);

    expect(screen.getAllByText("thprac v2.3.1.1 適用済み")).toHaveLength(3);
    expect(screen.getAllByText("リプレイずれの軽減のため、録画時に適用しています")).toHaveLength(2);
    expect(
      screen.getByText("リプレイ選択直後にゲーム本体が停止する不具合を回避するため、録画時に適用しています"),
    ).toBeTruthy();
  });
});
