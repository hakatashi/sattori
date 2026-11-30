# th16の画面上fps表示の補正（Issue #83）

- **検証日**: 2026-12-01
- **対象**: th16（ver1.00a）。実装は`worker/mods/th16_replay_autoplay/dllmain.cpp`の`realtimeExtra`。判断は [`0090`](../decisions/0090-th16-frame-sync-plan-and-replay-list-detection.md)
- **環境**: 自宅ワーカー機のDocker（CPU描画、`--cpus 4`、実時間の経路）。リプレイは`th16_04`（スペルプラクティス、20秒）。**ローカルのみ**で、GPU・EC2は未確認
- **結論**: fps表示の補正のRVAを特定してMODに組み込んだ。`FPS_LIMIT_TARGET_HZ=30`では、補正なしだと表示が15〜19fpsだったのが、補正ありだと46〜54fps
  （等倍換算）に変わった。補正が効いていることは確認できたが、CPU描画の実測が落ちているため「60.0fps」までは確かめられていない。

## 調査

`research/touhou-recorder/scripts/90_find_fps_timer_callsites.py games/th16/th16.exe`（th15の[reports/93](../../research/touhou-recorder/reports/93_phase93_th15_fps_display_correction.md)と同じ手順）。

| RVA | 内容 |
| --- | --- |
| `0x26467` | fps書式文字列(`0x4921e8`)の`push` |
| `0x262f0` | fpsの更新。`call 0x5b130`（戻り先`0x26300`）の時刻と前回時刻`[esi+0x10]`の差を、フレーム数`[esi+0x1c]`で割って`[esi+0x30]`へ入れる |
| `0x5b130` | 時刻取得関数（doubleの秒を返す。`push ebx; mov ebx, esp; ...; push ebp; mov ebp, esp`で戻り先が`[ebp+4]`）。QueryPerformanceCounterの戻り先は`0x5b17e`。30か所から呼ばれる |

`0x75884`のQPC（戻り先`0x7588a`）はスタックプロテクタのクッキーの初期化で、fpsとは無関係。
実装は`InstallFpsDisplayCorrectionHookViaCaller(0x0005b17e, 0x00026300)`（th14・th15と同じ形）。

## 結果（`FPS_LIMIT_TARGET_HZ=30`、補正倍率0.5、リプレイ再生中の画面右下の表示）

| 条件 | 表示（55・65・75・85・95秒地点） |
| --- | --- |
| 補正なし（フックを外したDLL） | 15.9 / 17.8 / 14.8 / 18.0 / 19.0 |
| 補正あり | 51.0 / 53.1 / 54.0 / 46.0 / 54.1 |

30Hzで上限をかけているので、補正なしでは30を超えられない。補正ありで46〜54が出ることが、補正の効果を示す（実測は約23〜27Hzで、
CPU描画の負荷で30に届かず、補正で2倍に見えている）。2本の録画は同じ負荷・同じ場面ではないので、倍率の厳密な比較はしていない。
MODのログに`InstallFpsDisplayCorrectionHook: IAT hook OK (scale=0.5000, targetRva=0x0005b17e, n=1)`が出ている。

## 注意・限界

- **CPU描画の実時間は1280x960では使えない**。上の録画は重複フレーム率が50%を超えて破棄判定になり（出力は残る）、メニュー操作も取りこぼしやすい
  （等倍・30Hzとも。30Hzでメニューを通すには`MENU_WAIT_EXTRA_SCALE=3`が要った）。12Hzは起動画面の静止で早期終了した。
  補正の確認は動画の目視にとどまる。**本来の利用先であるGPUの段（g6f）は検証できていない**。
- 等倍・2倍速で倍率1.0となり偽装しないことは、th15・th14の検証（reports/93・103）からの判断で、th16では確かめていない。
- **同じWINEPREFIXを複数のコンテナで共有しない**（`verify-recording-locally` skill）、**複製した資産はrootに戻す**（今回、所有者が`hakatashi`のままで
  `wineserver: ... is not owned by you`で起動しなかった）。
