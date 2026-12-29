# 0101. th17はスコアのカンスト解除版の実行ファイルで録画し、無印でカンストしたリプレイはずれとみなさない

- **状態**: 有効
- **決定日**: 2026-12-29
- **対象**: worker / packages/shared / docs
- **関連**: Issue #85、[`0085`](0085-th14-frame-sync-plan-without-gpu.md)・[`0087`](0087-spell-practice-timeout-replay-list-detection.md)・
  [`0091`](0091-th16-frame-sync-plan-and-replay-list-detection.md)、
  [`docs/reports/2026-12-29-th17-local-verification.md`](../reports/2026-12-29-th17-local-verification.md)、
  [`docs/reports/2026-12-29-th17-ec2-verification.md`](../reports/2026-12-29-th17-ec2-verification.md)

th17（東方鬼形獣 ver1.00b）は無印の`th17.exe`ではなく`th17_score_uncap.exe`で録画する。
**ヘッダの記録が9,999,999,990点ちょうどのリプレイは、再生すると記録を超えるのが正常である**。

## 背景

無印のth17はスコアが9,999,999,990点で頭打ちになる。解除版（WBaWC score cap mod by 32th System）で記録された
高得点のリプレイは100億点を超える値をヘッダに持ち、無印で再生すると画面の点数が記録に届かない。

## 決定

- **`GameConfig.game_exe`は`th17_score_uncap.exe`**。配布されている実行ファイルを、手を加えずに使う。
- **無印でカンストしたリプレイの判定**: 記録スコアが上限ちょうどで、再生の最大値が上限以上なら、ずれ無しとみなす
  （`worker/recording/modlog.py`の`UNCAPPED_GAME_SCORE_CAPS`と`check_replay_desync`）。
- **録画の段はth14〜th16・th20と同じ**自宅→`c7i.4xlarge`→`.2xlarge`帯（`recordingPlan.ts`の`frameSync1280Plan(TH17_FACTORS)`）。
- **終了検知は画面静止と一覧画面の照合の2本**（`replay_list_detect=True`、[`0087`](0087-spell-practice-timeout-replay-list-detection.md)）。

## 根拠

- 配布の実行ファイルと無印の差は28か所の即値だけで、公開されているパッチの内容で説明できる。公開パッチが2026-08-03に
  削除した5か所も含むが、静的に読んだ範囲では録画に影響しない（照合の詳細はローカル検証の報告書）。
- 上限の判定を入れないと、無印でカンストしたリプレイがすべて「ずれの疑い」になる。
- 一覧画面は背景の動きで静止判定のMADが0.7〜1.5まで上がり、閾値2.0に余裕が無い。照合のMADは一覧画面で約1、
  プレイ中は最小でも69で、閾値15から大きく離れている。

## 採らなかった選択肢

- **無印の`th17.exe`で録画する**: 100億点を超えるリプレイで画面の点数が誤ったものになり、ずれ検知も誤る。
- **最新の公開パッチを自前で当てた実行ファイルを作る**: 削除された5か所に実害が見つかっていない。公開パッチには
  アドレスの1バイトずれが2か所あり、そのまま当てると壊れる。
- **カンストしたリプレイの照合をやめる（検証不能にする）**: 上限に届く前のずれは検知できるので、その分は残す。

## 影響範囲

- 上限に達した後のずれは検知できない（記録に本来のスコアが無い）。
- ゲーム本体を差し替えるときは、カンスト解除版も同じバージョンのものに揃える。
- `worker/record_th17.py`・[`worker/docs/titles/th17.md`](../../worker/docs/titles/th17.md)・`packages/shared/src/recordingPlan.ts`。
