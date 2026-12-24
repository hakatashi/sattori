# 0095. パーサーの `splits[].score` は全作品で面の終了時のスコアにする

- **状態**: 有効
- **決定日**: 2026-12-25
- **対象**: packages/replay-parser / packages/shared
- **関連**: Issue #490、[`0094`](0094-desync-final-stage-score-only-for-stage-end-titles.md)、
  [`docs/reports/2026-12-25-split-score-stage-end-verification.md`](../reports/2026-12-25-split-score-stage-end-verification.md)

`splits[].score` はゲームのリプレイ選択画面に出る「面の終了時のスコア」を返す（パーサー 2.0.0）。
ファイルの生値ではないので、th09以降の `splits[].score` を面の開始時の値として扱わないこと。

## 背景

th06〜th08 のファイルは面の終了時、th09以降は開始時のスコアを持ち、パーサーはそのまま返していた。
同じ名前の項目の意味が作品で違うことが、リプレイずれの見逃し（#485）の原因にもなった。

## 決定

- th09以降は、次の `splits` の開始時の値を使う（番号ではなく並びで次を決める。th128は番号が飛ぶ）。
  最後の面はヘッダのスコア（`types.ts` の `toStageEndScores()`）。
- th09 の最後の面は `null`（ファイルに総スコアが無い）。th20 で面の記録を途中までしか読めなかった場合の
  最後の `splits` も `null`。
- **開始時のスコアは別の項目として残さない**。前の面の `score`（最初の面は0）で導ける。
- `score` 以外の項目は開始時のまま。全作品で同じ扱いになる。

## 採らなかった選択肢

- **開始時のスコアも別項目で返す**: 上のとおり導出できる。
- **th09 の最後の面に開始時の値を残す**: 同じ項目に2つの意味が混ざる。
- **ワーカーの `FINAL_STAGE_SCORE_AT_STAGE_END_GAMES` を外す**: 2.0.0より前に作られたジョブの
  `finalStageScore` は開始時の値のままで、再実行すると #485 の見逃しが再発する。

## 影響範囲

- `ReplayInfo.finalStageScore`（`packages/shared/src/replay.ts`）: 新しいジョブでは th10以降でも
  ヘッダのスコアと同じ値になる。
- 新しいタイトルのデコーダが開始時の値を読む場合は `toStageEndScores()` を通すこと。
