import { describe, expect, it } from "vitest";
import {
  isGameId,
  isSupportedGame,
  isTerminalStatus,
  DEFAULT_RECORDING_OPTIONS,
  ADMIN_JOB_LIST_DEFAULT_LIMIT,
  ADMIN_JOB_LIST_MAX_LIMIT,
  DEFAULT_MONTHLY_COST_LIMIT_USD,
  GAME_IDS,
  GAME_TITLES,
} from "./index.js";

describe("shared", () => {
  it("th06・th07・th08・th11・th12 が録画対応タイトル(Issue #13でth08、th06対応でth06、th11対応でth11、th12対応でth12を追加)", () => {
    expect(isSupportedGame("th06")).toBe(true);
    expect(isSupportedGame("th07")).toBe(true);
    expect(isSupportedGame("th08")).toBe(true);
    expect(isSupportedGame("th11")).toBe(true);
    expect(isSupportedGame("th12")).toBe(true);
    // th13・th14はIssue #79・#80で録画対応。th143はパーサー的には認識できるが録画には未対応(MOD移植が未着手)。
    expect(isSupportedGame("th13")).toBe(true);
    expect(isSupportedGame("th14")).toBe(true);
    // th16はIssue #83で録画対応。
    expect(isSupportedGame("th16")).toBe(true);
    // th17はIssue #85で録画対応。
    expect(isSupportedGame("th17")).toBe(true);
    // th18はIssue #86で録画対応。
    expect(isSupportedGame("th18")).toBe(true);
    expect(isSupportedGame("th143")).toBe(false);
    expect(isGameId("th143")).toBe(true);
    expect(isGameId("th16")).toBe(true);
    expect(isGameId("th99")).toBe(false);
  });

  it("GAME_TITLESの全タイトルにenglishHyphenatedNameが存在し、ソフトハイフンを除去するとenglishNameと一致する", () => {
    for (const id of GAME_IDS) {
      const titleInfo = GAME_TITLES[id];
      expect(titleInfo).toBeDefined();
      expect(titleInfo.englishHyphenatedName).toBeTruthy();
      expect(titleInfo.englishHyphenatedName.replaceAll("\xad", "")).toBe(titleInfo.englishName);
    }
  });

  it("終端状態を正しく判定する", () => {
    expect(isTerminalStatus("done")).toBe(true);
    expect(isTerminalStatus("failed")).toBe(true);
    expect(isTerminalStatus("recording")).toBe(false);
    expect(isTerminalStatus("queued")).toBe(false);
  });

  it("ウォーターマークはデフォルトON", () => {
    expect(DEFAULT_RECORDING_OPTIONS.watermark).toBe(true);
  });

  it("管理API(admin.ts)の定数がindexからre-exportされている(Issue #51)", () => {
    expect(ADMIN_JOB_LIST_DEFAULT_LIMIT).toBe(20);
    expect(ADMIN_JOB_LIST_MAX_LIMIT).toBe(100);
  });

  it("月間コストガード(settings.ts)の既定値がindexからre-exportされている(Issue #14)", () => {
    expect(DEFAULT_MONTHLY_COST_LIMIT_USD).toBe(50);
  });
});

