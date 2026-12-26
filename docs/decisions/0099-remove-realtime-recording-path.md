# 0099. ワーカーから実時間の録画経路とGPU描画を撤去し、録画方式をフレーム同期の1本にする

- **状態**: 有効
- **決定日**: 2026-12-26
- **対象**: worker / packages/shared / apps/api / apps/web / docs
- **関連**: Issue #501（親 #499、前段 #500、後続 #502）、#93、#290、[`0098`](0098-remove-gpu-steps.md)、
  [`0077`](0077-worker-frame-sync-recording-path.md)、
  [`docs/reports/2026-12-26-remove-realtime-path-verification.md`](../reports/2026-12-26-remove-realtime-path-verification.md)。
  置き換える決定: [`0012`](0012-crop-geometry-after-window-stabilizes.md)・
  [`0014`](0014-slow-motion-scaling-across-pipeline.md)・
  [`0065`](0065-speedup-delivery-frame-rate-by-output-option.md)

ワーカーの録画は`recording/framesync.py`だけになり、x11grab・PulseAudioの録音・倍速・同期マーカー・GPU描画・
ワーカー内リトライ・重複フレーム率の判定は無くなった。**ジョブ専用のPulseAudio sinkとXvfb、起動側が渡す
`CAPTURE_MODE=frame_sync`は、使われていないように見えても消さないこと**（下の「残すもの」）。

## 背景

[`0098`](0098-remove-gpu-steps.md)でGPUの段が無くなり、実時間で録る段も無くなった。それでもワーカーには、呼ばれない
`pipeline.py`とその周辺（`ffmpeg.py`・`timing.py`・`sync_marker.py`・`gpu_display.py`）が残っていた。フレーム同期の経路が
そこから定数や起動処理を借りていたので、どこまでが生きたコードなのかが読み取りにくかった。

## 決定

- **ワーカー**: `pipeline.py`・`ffmpeg.py`・`timing.py`・`sync_marker.py`・`gpu_display.py`・`Dockerfile.gpu`を消す。
  `framesync.py`が借りていたものは、終了検知の回数・秒数を`recording/end_detection.py`へ、ゲームの起動と失敗時の診断を
  `recording/launch.py`へ移す。`GPU_WORKER`・`FPS_LIMIT_TARGET_HZ`・`CAPTURE_MODE`は読まない。
- **段の型**: `captureMode`は`"frameSync"`だけにし、`speed`を消す。新しいジョブは`options.recordingSpeed`を書かない。
  **`captureMode`の無い旧レコードは実時間、`recordingSpeed`の無いレコードは等倍として読み続ける**（管理画面とコスト推定）。
- **実験ジョブ**: `captureMode: "realtime"`と1以外の`speed`は400で弾く。廃止前の実時間の実験ジョブを再実行すると、
  フレーム同期で録る。
- **生データの倍率のメタデータ**（`sattori-time-scale`、[`0015`](0015-resume-from-raw-video-checkpoint.md)）は、書くのも読むのも
  やめる。生データから再開するのは同じジョブのリトライだけで、倍速の段は#500のデプロイ時に実行中のジョブが
  0件だったので、倍速の生データから再開するジョブはもう現れない。旧イメージはメタデータの欠損を等倍とみなすので、
  新旧のイメージが混在しても壊れない。
- **API**: `GetJobResponse.queuePosition`・`queueEstimatedWaitSeconds`を消す。`recordingSpeed`・`captureMode`は残す
  （過去の倍速ジョブの「変換前の動画は早送り」の注記と、開いたままの古いフロントが読むため）。
- **MOD統合テスト**: `--capture-mode realtime`を消す（[`0084`](0084-mod-integration-test-defaults-to-frame-sync.md)）。

**残すもの**:

- **ジョブ専用のPulseAudio sinkとXvfb**。録画には使わないが、ゲームとWineが起動時に要求する。
- **`GameConfig.dxvk_dll_overrides`**。th06ncのWINEPREFIXに配置済みのDXVKを使わせない指定で、CPU描画に要る。
- **起動側が渡す`CAPTURE_MODE=frame_sync`**。#501より前のイメージは、これが無いと実時間で録る。ECRに残る1世代前へ
  戻したときと、自宅ワーカーが古いイメージを使っているあいだに要る。
- **MODの倍速・同期マーカー**。環境変数が無ければ働かない。撤去は#502（MODの再ビルドと資産の差し替えを伴うので分ける）。

## 根拠

- 実時間の経路は、落ちフレーム・A/Vずれ・ホスト負荷への感度をそれぞれ別の仕組みで抑えていた。フレーム同期では
  これらが起きないので、対策ごと要らない。
- フレーム同期ではリプレイの再生区間が決定的に進むので、変更の前後で同じリプレイを録り、再生区間の長さと到達スコアを
  比べれば退行を確かめられる。検証用イメージの実験ジョブで全タイトルを確かめた（上の報告書）。

## 採らなかった選択肢

- **`CAPTURE_MODE`が無いときはエラーにする**: 新しいイメージには経路が1つしかないので、値を確かめる意味が無い。
- **ワーカー内のリトライをフレーム同期へ移す**: 決定的なので、同じ条件でやり直しても結果は変わらない（[`0077`](0077-worker-frame-sync-recording-path.md)）。
  Wineクラッシュのような非決定的な失敗は、Step Functionsのリトライ（決定的な失敗とみなし最大3回）に任せる。
- **`GetJobResponse`から`recordingSpeed`も消す**: 過去の倍速ジョブの「変換前の動画」が早送りであることを示せなくなる。

## 影響範囲

一部だけが無効になる決定（それ以外の部分は有効）:

| 決定 | 無効になる部分 |
| --- | --- |
| [`0010`](0010-slow-motion-no-worker-side-branching.md) | 低速・倍速録画そのもの。ワーカーに段・タイトル・自宅/EC2の分岐を作らない方針は有効 |
| [`0013`](0013-per-job-pulseaudio-sink.md) | sinkからの録音。sinkの作成と分離は有効 |
| [`0015`](0015-resume-from-raw-video-checkpoint.md) | 倍率をメタデータで運ぶ部分。カット範囲を運ぶことと、S3の実体で再開を決めることは有効 |
| [`0039`](0039-end-template-freeze-timeout.md) | 実時間での5分の数え方（今は動画の時間で数える） |
| [`0054`](0054-detect-wine-crash-via-wine-log-not-duration-ratio.md) | ワーカー内でのリトライ。`wine.log`で検知して破棄することは有効 |
| [`0059`](0059-cut-range-decided-by-recorder.md) | 壁時計時刻からの換算と同期マーカー。録画スクリプトが範囲を決めて渡すことは有効 |
| [`0077`](0077-worker-frame-sync-recording-path.md) | `CAPTURE_MODE`による実時間の経路との分岐 |
| [`0083`](0083-remove-cpu-slow-motion-code.md) | 残していた倍速・等倍の実時間の経路と、旧チェックポイントの等倍化 |
| [`0084`](0084-mod-integration-test-defaults-to-frame-sync.md) | `--capture-mode realtime` |

- 録画: `worker/recording/`（[`recording-package.md`](../../worker/docs/recording-package.md)）
- 段の型: `packages/shared/src/recordingPlan.ts`（[`packages/shared/README.md`](../../packages/shared/README.md)）
