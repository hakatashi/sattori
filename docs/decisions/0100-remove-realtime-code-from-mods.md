# 0100. MODから倍速・実時間録画のコードを撤去し、`present/limiter`はメニュー操作の区間のために残す

- **状態**: 有効
- **決定日**: 2026-12-29
- **対象**: worker（`worker/mods/`）/ docs
- **関連**: Issue #502（親 #499、前段 #500・#501）、[`0099`](0099-remove-realtime-recording-path.md)、
  [`0076`](0076-mod-core-and-present-bus.md)、
  [`docs/reports/2026-12-29-remove-realtime-mods-verification.md`](../reports/2026-12-29-remove-realtime-mods-verification.md)

MODの録画方式もフレーム同期の1本になった。`FRAME_SYNC_PIPE`が無いときは、メニュー操作とスコア監視だけが動く。
**`present/limiter`と`audio/dsound`は実時間の録画の名残に見えるが、フレーム同期が使うので消さないこと**。

## 背景

[`0099`](0099-remove-realtime-recording-path.md)でワーカーは実時間の録画をやめ、MODへ倍速・上限・同期マーカーの環境変数を
渡さなくなった。MODには働かないコードと、「フレーム同期のとき／でないとき」の分岐が残っていた。

## 決定

- **消すもの**: `clock/speed_hack`・`clock/fps_display`・`clock/time_warp.h`・`audio/sync_marker`・`audio/wasapi`・
  `core/code_patch`（th12のfps表示の補正だけが使っていた）、`dsound`の周波数の拡縮、`time_scale`の倍率。環境変数
  `FPS_LIMIT_TARGET_HZ`・`SPEED_HACK_MULTIPLIER`・`SYNC_MARKER_TRIGGER`・`MENU_WAIT_EXTRA_SCALE`は読まない。
- **`present/limiter`は残す**。フレーム同期が上限を解除するのはメニュー操作が終わってからで、それまでの区間と録画の停止後は
  これが60fpsに抑える（`frame_sync::Install`がハンドラを登録する）。目標は60fps固定にし、実時間の録画用の入口は消す。
- **`audio/dsound`は残す**。役目は、作られたバッファを仮想ミキサ（`audio/virtual/dsound_mixer`）へ通知することだけになる。
- **メニューの待ちはフレーム同期側の値に揃える**。`titleWaitMsFrameSync`・`waitMsFrameSync`を消し、その値を`titleWaitMs`・
  `waitMs`へ移す。録画での待ちは変わらない。
- **`TitleSpec`から`installLimiter`・`limiterOnlyWhenScaled`・`realtimeExtra`を消す**。

## 根拠

- 全15タイトルのリプレイを、変更後のMODを焼き込んだ検証用イメージで録り直し、再生区間の長さとスコアを前段の検証と
  比べた（上の報告書）。
- `audio/wasapi`が行っていたのは周波数の拡縮と同期マーカーの再生だけだった。Issue #502は「`wasapi`のフックは
  フレーム同期も使うので残す」としていたが、フレーム同期が使うのは別のソースの`audio/virtual/wasapi_mixer`である。
- `dsound`はバッファに`DSBCAPS_CTRLFREQUENCY`を強制していた。`SetFrequency`で拡縮するための指定で、仮想ミキサは
  周波数を自分で計算するので要らない。

## 採らなかった選択肢

- **`present/limiter`も消す**: メニュー操作は別のスレッドがPresentの回数を数えながらキーを送る。上限なしでゲームを進めると
  キーを送るタイミングが変わり、操作の空振りを全タイトルで確かめ直すことになる。
- **`MENU_WAIT_EXTRA_SCALE`を残す**: フレーム同期では元々効かない。fpsが落ちる環境でも、フレーム数で待つので要らない。
- **`FRAME_SYNC_PIPE`が無いときは起動を失敗させる**: 録画せずにメニュー操作やRVAだけを確かめる使い方を残す。
- **消したコードを`research/archive/`へ移す**: 不採用のコードではなく使い終えたコードなので、git履歴で足りる
  （[`0083`](0083-remove-cpu-slow-motion-code.md)と同じ）。

## 影響範囲

- [`0076`](0076-mod-core-and-present-bus.md)のうち、メニュー待ちの倍率・`MENU_WAIT_EXTRA_SCALE`・低速録画での起動待ちの延長・
  同期マーカーのログ契約とゴールデンは無効になる。`core/`への集約とPresentのイベントバスは有効。
- [`0099`](0099-remove-realtime-recording-path.md)の「残すもの」のうち、MODの倍速・同期マーカーは無くなる。
- **MODはタイトル資産（S3）に入っている**。ワーカーイメージの更新では入れ替わらないので、全タイトルの資産を差し替えて
  初めて本番に反映される。どちらを先に出しても動く（ワーカーが渡す環境変数と、読むログ行は変わらない）。
- ソースの構成: [`worker/docs/mods.md`](../../worker/docs/mods.md)。ビルド: `build-mods` skill。
