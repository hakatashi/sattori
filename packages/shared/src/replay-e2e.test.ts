import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseReplay } from "@sattori/touhou-replay-parser";
import { describe, expect, it } from "vitest";
import { fromParsedReplay, isThpracPracticeReplay, parseReplayInfo } from "./replay.js";

/**
 * Issue #7 の完了条件（th07リプレイから ReplayInfo を抽出できる）を、
 * replay-parser -> fromParsedReplay という実際の利用経路そのままで検証する。
 * フィクスチャは `packages/replay-parser/test-fixtures/**` にチェックイン済みの
 * 実リプレイ（ユーザー自身の作成物）を参照する。
 */
const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../replay-parser/test-fixtures",
);
const TH06_FIXTURE = path.join(FIXTURES_DIR, "th06/th6_02.rpy");
const TH07_FIXTURE = path.join(FIXTURES_DIR, "th07/th7_07.rpy");
// th143 はパーサー的には認識できるが、Sattoriの録画対応タイトルには含まれない
// (isSupportedGame が false を返す) ため、parseReplayInfo の unsupported_game 検証に使う。
// (th11はth11対応で録画対応タイトルに追加されたため、この検証には使えなくなった)
const TH16_FIXTURE_ENDURANCE = path.join(FIXTURES_DIR, "th16/th16_03.rpy");
const TH16_FIXTURE_DEFEAT = path.join(FIXTURES_DIR, "th16/th16_04.rpy");
const TH17_FIXTURE_ENDURANCE = path.join(FIXTURES_DIR, "th17/th17_02.rpy");
const TH17_FIXTURE_DEFEAT = path.join(FIXTURES_DIR, "th17/th17_03.rpy");
const TH18_FIXTURE_DEFEAT = path.join(FIXTURES_DIR, "th18/th18_03.rpy");
const TH18_FIXTURE_ENDURANCE = path.join(FIXTURES_DIR, "th18/th18_04.rpy");
const TH143_FIXTURE = path.join(FIXTURES_DIR, "th143/th143_01.rpy");

describe("replay-parser -> ReplayInfo end-to-end (th07)", () => {
  it("extracts a full ReplayInfo from a real th07 replay", async () => {
    const data = new Uint8Array(await readFile(TH07_FIXTURE));
    const result = parseReplay(data);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const info = fromParsedReplay(result.replay);
    expect(info).toMatchObject({
      game: "th07",
      player: "koyi",
      character: "MarisaA",
      difficulty: "Extra",
      score: 303766040,
      cleared: true,
    });
  });
});

describe("parseReplayInfo end-to-end (Issue #8)", () => {
  it("returns ReplayInfo（推定再生時間つき）for a real th07 replay", async () => {
    const data = new Uint8Array(await readFile(TH07_FIXTURE));
    const result = parseReplayInfo(data);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.info).toMatchObject({
      game: "th07",
      character: "MarisaA",
      difficulty: "Extra",
      score: 303766040,
      cleared: true,
    });
    expect(result.info.estimatedDurationSeconds).toBeGreaterThan(0);
  });

  it("録画対応タイトル（th06）は unsupported_game にならない", async () => {
    const data = new Uint8Array(await readFile(TH06_FIXTURE));
    const result = parseReplayInfo(data);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.info).toMatchObject({
      game: "th06",
      character: "ReimuA",
      difficulty: "Normal",
      score: 66329830,
    });
  });

  it("th16（Issue #83で録画対応）のスペルプラクティス（耐久・撃破）は unsupported_game にならない", async () => {
    for (const [fixture, score, frames] of [
      [TH16_FIXTURE_ENDURANCE, 720, 1788],
      [TH16_FIXTURE_DEFEAT, 1311970, 1209],
    ] as const) {
      const result = parseReplayInfo(new Uint8Array(await readFile(fixture)));
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.info).toMatchObject({
        game: "th16",
        player: "koyi",
        character: "Reimu",
        difficulty: "Lunatic",
        score,
        cleared: false,
      });
      expect(result.info.estimatedDurationSeconds).toBeCloseTo(frames / 60, 0);
    }
  });

  it("th17（Issue #85で録画対応）のスペルプラクティス（耐久・撃破）は unsupported_game にならない", async () => {
    for (const [fixture, score, frames] of [
      [TH17_FIXTURE_ENDURANCE, 0, 2088],
      [TH17_FIXTURE_DEFEAT, 778180, 1217],
    ] as const) {
      const result = parseReplayInfo(new Uint8Array(await readFile(fixture)));
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.info).toMatchObject({
        game: "th17",
        player: "koyi",
        character: "Reimu O",
        difficulty: "Normal",
        score,
        cleared: false,
      });
      expect(result.info.estimatedDurationSeconds).toBeCloseTo(frames / 60, 0);
    }
  });

  it("th18（Issue #86で録画対応）のスペルプラクティス（撃破・耐久）は unsupported_game にならない", async () => {
    for (const [fixture, score, frames] of [
      [TH18_FIXTURE_DEFEAT, 1485360, 1291],
      [TH18_FIXTURE_ENDURANCE, 0, 2387],
    ] as const) {
      const result = parseReplayInfo(new Uint8Array(await readFile(fixture)));
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.info).toMatchObject({
        game: "th18",
        player: "koyi",
        character: "Reimu",
        difficulty: "Lunatic",
        score,
        cleared: false,
      });
      expect(result.info.estimatedDurationSeconds).toBeCloseTo(frames / 60, 0);
    }
  });

  it("録画未対応タイトル（th143）は unsupported_game として日本語メッセージを返す", async () => {
    const data = new Uint8Array(await readFile(TH143_FIXTURE));
    const result = parseReplayInfo(data);
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.error.code).toBe("unsupported_game");
    expect(result.error.message).toContain("弾幕アマノジャク");
  });

  it("skipSupportCheck: true なら録画未対応タイトル（th143）も ReplayInfo を返す（Issue #431）", async () => {
    const data = new Uint8Array(await readFile(TH143_FIXTURE));
    const result = parseReplayInfo(data, { skipSupportCheck: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.info.game).toBe("th143");
  });

  it("破損ファイル（マジックバイト不正）は unknown_magic を返す", () => {
    const result = parseReplayInfo(new Uint8Array([0, 1, 2, 3, 4, 5]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("unknown_magic");
  });

  it("4バイト未満のファイルは too_short を返す", () => {
    const result = parseReplayInfo(new Uint8Array([0, 1]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("too_short");
  });

  it("未知の版番号のth06系リプレイは unknown_version とマジック・版番号を返す（Issue #469）", async () => {
    const data = new Uint8Array(await readFile(TH06_FIXTURE));
    data[0x04] = 0x01;
    data[0x05] = 0x02; // 0x0201: 未知の版番号
    const result = parseReplayInfo(data);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({
      code: "unknown_version",
      message: expect.stringContaining("まだ対応していません"),
      magic: "T6RP",
      formatVersion: 0x0201,
    });
  });

  it("corrupt はマジックだけを返す", () => {
    const result = parseReplayInfo(new Uint8Array([0x54, 0x37, 0x52, 0x50]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: "corrupt", message: expect.any(String), magic: "T7RP" });
  });
});

describe("thpracの練習モードのリプレイの判別（Issue #479）", () => {
  // 以下の th6_04・th7_01・th8_04・th10_12・th10_13・th12_04・th14_06・th15_05・th16_05・th20_13・th20_14 は、
  // thprac 2.3.1.1 を入れて記録した実リプレイ（packages/replay-parser/README.md「ThpracReplayData」）。
  it.each([
    "th06/th6_04.rpy",
    "th07/th7_01.rpy",
    "th08/th8_04.rpy",
    "th10/th10_12.rpy",
    "th14/th14_06.rpy",
    "th15/th15_05.rpy",
    "th16/th16_05.rpy",
    "th20/th20_14.rpy",
  ])("%s は練習モードと判定する", async (fixture) => {
    const result = parseReplayInfo(new Uint8Array(await readFile(path.join(FIXTURES_DIR, fixture))));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isThpracPracticeReplay(result.info)).toBe(true);
  });

  it.each([
    // mode: 0 の補助データ（練習モードを使わない通しのプレイ）
    "th12/th12_04.rpy",
    "th20/th20_13.rpy",
    // thpracを入れた通しのプレイ（チャンク無し）と、thpracを使わない素のリプレイ
    "th10/th10_13.rpy",
    "th07/th7_07.rpy",
  ])("%s は練習モードと判定しない", async (fixture) => {
    const result = parseReplayInfo(new Uint8Array(await readFile(path.join(FIXTURES_DIR, fixture))));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isThpracPracticeReplay(result.info)).toBe(false);
  });
});
