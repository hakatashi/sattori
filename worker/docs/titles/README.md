# タイトル別の技術的背景

対応タイトルごとの「なぜこの設定なのか」「何を踏んだか」を1タイトル1ファイルで置く場所
（`docs/documentation-guidelines.md` の分類 ②）。**そのタイトルのゲームデータ・MOD・
`GameConfig` を触る前に、該当する1件だけを開くこと。**

タイトル横断で効く判断（終了検知の方式・録画方式・カット範囲）は
[`docs/decisions/`](../../../docs/decisions/README.md) にある。タイトルを問わない参照仕様は
[`recording-package.md`](../recording-package.md)（録画パイプラインのモジュール構成）・
[`mods.md`](../mods.md)（フック DLL のソース構成）・
[`title-assets.md`](../title-assets.md)（ゲームデータ等の資産アーカイブ）。

## 一覧

| タイトル | 背景 | 特に外しやすい点 |
| --- | --- | --- |
| th06 東方紅魔郷 | [th06.md](th06.md) | 実行ファイルを `th06.exe` へリネームしない（VsyncPatch） |
| th06c 東方紅魔郷: Classic | [th06c.md](th06c.md) | 64bit・Steamworks APIスタブ必須・入力はGetProcAddressフック経由 |
| th06nc 東方紅魔郷: New Classic | [th06nc.md](th06nc.md) | CPU描画はMODのBC7展開が必須・ローダーロック対策必須 |
| th07 東方妖々夢 | [th07.md](th07.md) | 日本語フォントの配置・レジストリ登録 |
| th08 東方永夜抄 | [th08.md](th08.md) | ゲームデータは ver1.00d 相当（ver1.00a は fps 暴走） |
| th09 東方花映塚 | [th09.md](th09.md) | 対戦形式(1P/2P)だが録画パイプラインには無関係・リプレイに最終スコアが無く、デシンクの事後検知は未実装 |
| th10 東方風神録 | [th10.md](th10.md) | 「バグマリ」修正オプションは記録時設定と要一致・終了検知は絞り込み領域 |
| th11 東方地霊殿 | [th11.md](th11.md) | 入力は GetKeyboardState 経由・終了検知は画面静止のみ |
| th12 東方星蓮船 | [th12.md](th12.md) | 入力はth10方式・メニュー構造はth11方式のハイブリッド |
| th13 東方神霊廟 | [th13.md](th13.md) | ver1.00c非Steam版のみ・メニューはDown x3(Extra未解放前提)・フレーム同期 |
| th14 東方輝針城 | [th14.md](th14.md) | ver1.00b非Steam版のみ・メニューはDown x3・`th14.cfg`のオフセット0x39を0に(解像度ダイアログで止まる)・フレーム同期 |
| th15 東方紺珠伝 | [th15.md](th15.md) | フレーム同期・入力はth10方式（GetDeviceState） |
| th16 東方天空璋 | [th16.md](th16.md) | ver1.00a・メニューはDown x3・入力はDIK(th14・th15と同じ)・フレーム同期・スペプラ耐久の時間切れは一覧画面の照合で検知 |
| th17 東方鬼形獣 | [th17.md](th17.md) | ver1.00b・**カンスト解除版の`th17_score_uncap.exe`で録る**・プロセス名は15バイトに切る・メニューはDown x3・スペプラ耐久の時間切れは一覧画面の照合で検知 |
| th18 東方虹龍洞 | [th18.md](th18.md) | ver1.00a・**カンスト解除版の`th18_score_uncap.exe`をスクリプトで作って録る**・**thpracが無いとExtraがずれる**・入力はGetKeyboardState経由(th11・th20と同じ)・メニューはDown x3・スペプラ耐久の時間切れは一覧画面の照合でしか終わらない |
| th20 東方錦上京 | [th20.md](th20.md) | cfg は `%APPDATA%`・Present フック必須・thprac 必須 |
| th128 妖精大戦争 | [th128.md](th128.md) | thprac 必須(無いとリプレイ選択直後にフリーズ)・終了検知は画面静止のみ |

## 新しいタイトルを足すとき

このディレクトリに `thNN.md` を1つ足し、上の一覧と
[`worker/README.md`](../../README.md) の対応タイトル表に1行ずつ追加する。README 本体には
背景を書かない（タイトル数に比例して増えるため。Issue #112・#115）。

書く内容は「他タイトルの慣習をそのまま流用すると外すところ」を優先する。実機検証で得た
数値そのものは [`docs/reports/`](../../../docs/reports/README.md) か touhou-recorder の
`reports/NN` に置き、ここからは参照する。
