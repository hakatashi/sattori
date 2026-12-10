# 0091. th16の録画の段は、GPUの段を持たないフレーム同期の3段にし、スペルプラクティスの耐久時間切れは一覧画面の照合でも検知する

- **状態**: 有効
- **決定日**: 2026-11-30
- **対象**: packages/shared / worker / docs
- **関連**: Issue #83、Epic #399、[`0085`](0085-th14-frame-sync-plan-without-gpu.md)・[`0087`](0087-spell-practice-timeout-replay-list-detection.md)、
  [`worker/docs/titles/th16.md`](../../worker/docs/titles/th16.md)

th16（東方天空璋 ver1.00a、1280x960）の計画は、th14と同じ**自宅 → `cpu-fs-4xl` → `cpu-fs-2xl`（推定尺が長いと飛ばす）の
フレーム同期の3段のみ**。GPUの段（`gpu:*`）は持たない。

## 決定

- `recordingPlan.ts`の`frameSync1280Plan(TH16_FACTORS, { gpu: false })`で組み立てる（0085と同じ。配列だけの変更で、起動側にタイトルの分岐は無い）。
- スペルプラクティスを耐久で時間切れにしたリプレイが一覧画面へ戻るのはth13・th14・th20と同じなので、`GameConfig.replay_list_detect`を
  有効にする（0087）。テンプレートはこのマシンで録った一覧画面の中央値（160x120グレー）で、先頭行（19〜25行目）を除く。閾値は既定の15。
- **fps表示補正（`realtimeExtra`）はMODに入れておく**（2026-12-01追記）。実時間の低速・倍速だけで効くもので、現在の計画（GPUの段なし）では使われないが、
  GPUの段を足したときに備えてローカルで検証した（[`docs/reports/2026-12-01-th16-fps-display-correction.md`](../reports/2026-12-01-th16-fps-display-correction.md)）。

## 根拠

- GPUインスタンスでの録画は、Spot在庫の枯渇でsattori本体の環境では検証できていない。検証していない段は計画に入れない（0085・th13の#374と同じ扱い）。
- 一覧画面のテンプレート照合は、th16でも画面静止より確実に効く: 一覧画面の花びらの量しだいで静止判定のMADが閾値2.0を超えうる
  （ローカルの1本は偶然MAD≒1で静止検知が先に成立したが、保証は無い）。照合のMADは一覧画面で0.4〜1.2、プレイ中は最小でも約77と大差で分離できた
  （[`docs/reports/2026-11-30-th16-local-verification.md`](../reports/2026-11-30-th16-local-verification.md)）。

## 採らなかった選択肢

- **th15・th20と同じくGPUの段を最後に置く**: 未検証の段を本番の計画に入れることになる。検証できたら配列に足すだけで済む。
- **画面静止だけに頼る**: 上のとおり、花びらの量で成否が変わる。

## 影響範囲

`recordingPlan.ts`（`TH16_FACTORS`は実験ジョブの実測。自宅の値はローカルの4並列の負荷下での実測で、やや保守的）・同テスト・`worker/record_th16.py`・
`worker/docs/titles/th16.md`・`docs/known-limitations.md`。
