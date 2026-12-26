# 録画パイプライン(`recording/`)の構成

全タイトル共通の録画パイプライン本体である `recording/` パッケージの参照仕様。**録画の
挙動(ポーリング回数・画素比較の閾値・終了検知・合否の判定)を変えるときに、どのモジュールを
触るかをここで確かめてから開くこと。** ワーカー全体の構成は
[`worker/README.md`](../README.md) §2、タイトル固有の事情は [`titles/`](titles/README.md)。

## 1. 責務

録画方式はフレーム同期だけ([`0077`](../../docs/decisions/0077-worker-frame-sync-recording-path.md)。実時間の録画は
[`0099`](../../docs/decisions/0099-remove-realtime-recording-path.md)で廃止)。1回の録画は次の順に進む
(`framesync.attempt_recording_frame_sync()`):

1. Xvfbの起動、instanceディレクトリの複製、ゲームの起動とフックDLLの注入(`GameConfig.extra_dlls`はフックより前)。
   音声の出力先はジョブ専用のsinkにする([`0013`](../../docs/decisions/0013-per-job-pulseaudio-sink.md))。
2. MODが報告したフレームの形式を待ってffmpegを起動し、FIFOの映像を読ませる。
3. 動画の1秒につき8枚のサブ出力で終了を検知する。リプレイ選択画面のテンプレート照合
   ([`0011`](../../docs/decisions/0011-replay-end-template-matching.md))か、画面の静止で判定する。テンプレート照合の
   タイトルでは、画面が5分静止したらタイムアウト扱いで打ち切る([`0039`](../../docs/decisions/0039-end-template-freeze-timeout.md))。
4. 音声を結合し、フレーム数の三者照合・理論尺・スコアで合否を決める。カット範囲もここで決める
   ([`0059`](../../docs/decisions/0059-cut-range-decided-by-recorder.md))。

**秒数はどれも動画の秒**(フレーム番号/60)で数える。実時間で数えるのは、ゲームの停止の検知と録画の上限(120分)だけ。
**ワーカーの中ではリトライしない**(決定的なので、同じ条件でやり直しても結果は変わらない)。

処理落ちの早期検知とfps暴走検知は、真陽性の実績が無く正常なリプレイを誤検知したので削除した
([`0038`](../../docs/decisions/0038-remove-stutter-early-detection.md)・
[`0043`](../../docs/decisions/0043-remove-fps-runaway-detection.md))。同種の検知を足す前に読むこと。

## 2. モジュール一覧

**どこを触るか迷ったら、まずこの表で当たりを付けること**(分割の経緯は
[`0041`](../../docs/decisions/0041-worker-recording-package-split.md))。

| モジュール | 役割 |
| --- | --- |
| `cli.py` | `record_thNN.py` が共有する CLI(引数定義・ロガー) |
| `config.py` | `GameConfig` とその既定値の導出(`for_game()`)。パス類は `WORKER_ROOT` 起点。VsyncPatchを使うタイトルの画面上のfps表示の設定(`with_vpatch_fps_display_fix()`)もここ |
| `framesync.py` | **録画の本体**。FIFOの作成・ffmpegの起動(本出力と、終了検知用のサブ出力・進捗用プレビュー)・終了検知のループ・三者照合・理論尺との比較・音声のmux・合否の判定(`record_frame_sync()`) |
| `launch.py` | ゲームの起動と、失敗時の診断ログの出力。Wineクラッシュを見分ける文字列(`WINE_UNHANDLED_EXCEPTION_MARKER`)もここ |
| `instance.py` | Xvfb 起動・instance ディレクトリの複製・`vpatch.ini` の上書き・注入コマンド |
| `replay_fixup.py` | 録画前のリプレイの補正。th10の複数回保存されたリプレイのフレーム数を実値へ直す(`GameConfig.replay_fixup`、[`0096`](../../docs/decisions/0096-th10-resave-frame-count-rewrite-file.md)) |
| `process.py` | ゲームプロセスの探索・thprac のアタッチ・Wine の後片付け |
| `window.py` | ゲームのウィンドウが出たかの確認(thpracのアタッチの前提) |
| `end_detection.py` | 終了検知の参照画像・マスクの組み立てと、**ポーリングの回数・秒数** |
| `vision.py` | 画素比較とテンプレートの読み込み。**画素比較の閾値はここ** |
| `modlog.py` | MOD が書き出すログの読み取り(マーカー待ち・スコア照合・再生開始のフレーム) |
| `cut.py` | 配信版のカット範囲の決定 |
| `artifacts.py` | 進捗・デシンク検証結果・タイムアウト有無・カット範囲のファイル書き出し(別プロセスへの受け渡し) |

テストは `tests/test_recording_<モジュール名>.py` に対応させる(monkeypatch の当て方を
含む規約は [`docs/runbooks/worker-local-recording.md`](../../docs/runbooks/worker-local-recording.md) §1)。
