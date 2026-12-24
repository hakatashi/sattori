import { parseReplay, type ParsedReplay, type ReplayParseErrorCode } from "@sattori/touhou-replay-parser";
import { GAME_TITLES, isSupportedGame, type GameId } from "./games.js";

/**
 * リプレイファイル（.rpy）を解析して得られるプレイ内容の要約。
 * packages/replay-parser の `ParsedReplay` から Sattori のページA表示・録画メタデータに
 * 必要な項目だけを抜き出したサブセット（`fromParsedReplay` で変換する）。
 */
export interface ReplayInfo {
  /** 判定されたタイトル。 */
  game: GameId;
  /** プレイヤー名（リプレイに記録された表示名）。取得できなければ空文字列。 */
  player: string;
  /** 記録日時（元データの表記をそのまま保持）。 */
  date: string | null;
  /** 使用キャラ／機体（例: "霊夢A"）。判定できなければ null。 */
  character: string | null;
  /**
   * `character` の日本語ローカライズ名（例: th06の"ReimuA" → "霊符"）。
   * `@sattori/touhou-replay-parser` 側の `localizeCharacterName`
   * （thscoreboardのロケールデータを基に構築、詳細は同パッケージの
   * `character-names.ts` 参照）による変換で、`character` が未知の形式
   * （未知のMOD/パッチ由来の値など）の場合は null。
   */
  characterNameJa: string | null;
  /** `character` の英語ローカライズ名。同上の理由で null になる場合がある。 */
  characterNameEn: string | null;
  /** 難易度（例: "Hard", "Lunatic"）。 */
  difficulty: string | null;
  /** 到達／記録ステージ（例: "Stage 6", "All"）。 */
  stage: string | null;
  /** スコア。 */
  score: number | null;
  /**
   * 最後の`splits[].score`（パーサー2.0.0以降は全作品で面の終了時のスコア）。th10以降はヘッダの`score`から
   * 導くので`score`と同じ値になる。th06系・th07・th08は面の記録そのものの値で、ヘッダと食い違うリプレイが
   * th06系に実在するため、録画後のリプレイずれ検証がどちらに一致してもずれ無しとみなすのに使う。
   * **パーサー2.0.0より前に作られたジョブレコードでは、th10以降の値は面の開始時のスコア**（1面だけの
   * リプレイでは0）。このため照合に使うのは以前から終了時だったタイトルだけ（`worker/recording/modlog.py`の
   * `check_replay_desync()`、`docs/decisions/0094`）。ステージ記録を持たないタイトル・th09・読めない
   * リプレイ、およびこの項目の追加前に作られたジョブレコードでは null または未設定。
   */
  finalStageScore?: number | null;
  /** クリア（全面クリア）記録かどうか。判定できなければ null。 */
  cleared: boolean | null;
  /**
   * リプレイ本編の推定再生時間（秒）。`ParsedReplay.frameCount`（60fps前提）から算出。
   * MODのメニュー自動操作や終了検知ラグなど、録画パイプライン側のオーバーヘッドは
   * 含まないため、ジョブのタイムアウト設定等に使う場合はマージンを加算すること。
   * 対応タイトルでのみ取得可能（現状 th07・th10〜th18）。それ以外は null。
   */
  estimatedDurationSeconds: number | null;
  /**
   * thpracがリプレイに書き込んだ設定（`PRAC`チャンク）のうち、Sattoriが使う値（Issue #479）。
   * チャンクが無ければ null。この項目の追加前に作られたジョブレコードでは未設定。
   * `isThpracPracticeReplay()`でアップロード画面の警告に使うほか、ワーカー側でthpracを
   * 条件付きでアタッチする（Issue #480）ときの判断材料としてジョブレコードにも残す。
   */
  thprac?: ReplayThpracInfo | null;
}

/**
 * `ParsedReplay.thprac`（replay-parserの`ThpracReplayData`）から、JSONの生テキストと
 * 作品固有のキーを除いたもの。値の意味は同型のコメントを参照（`stage`は0始まり）。
 */
export interface ReplayThpracInfo {
  version: string | null;
  mode: number | null;
  stage: number | null;
  section: number | null;
  phase: number | null;
}

/**
 * thpracの練習モード（`mode >= 1`）で記録されたリプレイか（Issue #479）。素のゲームは
 * `PRAC`チャンクを読まず、面の頭から初期状態のまま入力列だけを再生するので、ほぼ確実に
 * ずれる（`docs/reports/2026-12-21-thprac-practice-replay-investigation.md`）。
 * `mode: 0`（th12霊夢A・th13魔理沙・th20で練習モード以外でも書かれる補助データ）と、
 * JSONが壊れていて`mode`が読めないものは対象外。
 */
export function isThpracPracticeReplay(info: Pick<ReplayInfo, "thprac">): boolean {
  const mode = info.thprac?.mode;
  return mode !== null && mode !== undefined && mode >= 1;
}

/**
 * `@sattori/touhou-replay-parser` の `ParsedReplay`（ステージ内訳など Sattori では
 * 使わない情報も含むリッチな型）を `ReplayInfo` に変換する。
 * replay-parser は単体でOSS公開できるよう Sattori 固有の型に依存しない設計に
 * なっているため、変換はこの Sattori 側（shared）で行う。
 */
export function fromParsedReplay(parsed: ParsedReplay): ReplayInfo {
  const finalSplit = parsed.splits[parsed.splits.length - 1];
  return {
    game: parsed.game,
    player: parsed.player ?? "",
    date: parsed.date,
    character: parsed.character,
    characterNameJa: parsed.characterNameJa,
    characterNameEn: parsed.characterNameEn,
    difficulty: parsed.difficulty,
    stage: parsed.stage,
    score: parsed.score,
    finalStageScore: finalSplit?.score == null ? null : finalSplit.score,
    cleared: parsed.cleared,
    estimatedDurationSeconds: parsed.frameCount === null ? null : Math.round(parsed.frameCount / 60),
    thprac:
      parsed.thprac === null
        ? null
        : {
            version: parsed.thprac.version,
            mode: parsed.thprac.mode,
            stage: parsed.thprac.stage,
            section: parsed.thprac.section,
            phase: parsed.thprac.phase,
          },
  };
}

/**
 * 表示言語に応じたローカライズ済みキャラ名（`characterNameJa`/`characterNameEn`、
 * `@sattori/touhou-replay-parser` の `localizeCharacterName` 由来）を返し、
 * 未知の形式などで取得できない場合は生の `character` にフォールバックする。
 * ページAの解析プレビュー（`apps/web`）とメール本文（`apps/api/src/ses.ts`）で
 * 同じ表記を出すために共有する。
 */
export function localizedCharacterName(info: ReplayInfo, language: string): string | null {
  const localized = language === "en" ? info.characterNameEn : info.characterNameJa;
  return localized ?? info.character;
}

/**
 * `ReplayParseErrorCode` に、Sattoriが録画対応していないタイトルを表す
 * `unsupported_game` を加えたコード。replay-parser自体はフォーマットの
 * 解析可否のみを扱い「録画対応しているか」は関知しないため、この区別は
 * replay-parser側の型ではなくSattori固有のものとしてここで定義する。
 */
export type ReplayParseFailureCode = ReplayParseErrorCode | "unsupported_game";

/** ページAのプレビューでそのまま表示できる、日本語の解析失敗メッセージ。 */
export interface ReplayParseFailure {
  code: ReplayParseFailureCode;
  message: string;
  /**
   * `code`が`unsupported_game`の場合のみ判明する検出タイトル。パースエラー計測
   * （`apps/web/src/api/analytics.ts`、Issue #142）がタイトル別の非対応率を
   * 出すために使う。
   */
  game?: GameId;
  /**
   * 既知のリプレイのマジック（`corrupt`・`unknown_version`のみ）と、未知の版番号
   * （`unknown_version`のみ）。replay-parserの`ReplayParseError`をそのまま引き継ぐ。
   * パースエラー計測で「どのタイトルのどの版が増えたか」を出すために使う（Issue #469）。
   */
  magic?: string;
  formatVersion?: number;
}

export type ParseReplayInfoResult =
  | { ok: true; info: ReplayInfo }
  | { ok: false; error: ReplayParseFailure };

const PARSE_ERROR_MESSAGES: Record<ReplayParseErrorCode, string> = {
  too_short: "リプレイファイルが破損しています",
  unknown_magic: "対応していないファイル形式です。東方Projectのリプレイファイル（.rpy）を指定してください",
  corrupt: "リプレイファイルが破損しています（データが壊れている可能性があります）",
  unknown_version:
    "このバージョンのゲームで保存されたリプレイにはまだ対応していません。対応までしばらくお待ちください",
};

export interface ParseReplayInfoOptions {
  /**
   * 録画対応タイトル（`isSupportedGame`）の絞り込みを飛ばすか（Issue #431）。
   * 未対応タイトルを検証する実験ジョブ（`POST /admin/experiments`）でのみ true を渡す。
   * 一般ユーザー経路（`POST /magic-links`・ページAのプレビュー）では使わない。
   */
  skipSupportCheck?: boolean;
}

/**
 * リプレイのバイト列から `ReplayInfo` を取得する（ページAのプレビュー用）。
 * `parseReplay` によるフォーマット解析に加え、Sattoriが録画対応していないタイトル
 * （`isSupportedGame`）も同じ `unsupported_game` エラーとして扱い、
 * いずれもユーザーにそのまま表示できる日本語メッセージを返す。
 * `options.skipSupportCheck` が true の場合のみ `isSupportedGame` 判定を飛ばす。
 */
export function parseReplayInfo(
  data: Uint8Array,
  options: ParseReplayInfoOptions = {},
): ParseReplayInfoResult {
  const result = parseReplay(data);
  if (!result.ok) {
    const { code, magic, formatVersion } = result.error;
    return {
      ok: false,
      error: {
        code,
        message: PARSE_ERROR_MESSAGES[code],
        ...(magic === undefined ? {} : { magic }),
        ...(formatVersion === undefined ? {} : { formatVersion }),
      },
    };
  }

  if (!options.skipSupportCheck && !isSupportedGame(result.replay.game)) {
    return {
      ok: false,
      error: {
        code: "unsupported_game",
        message: `${GAME_TITLES[result.replay.game].fullName} は現在録画に対応していません`,
        game: result.replay.game,
      },
    };
  }

  return { ok: true, info: fromParsedReplay(result.replay) };
}
