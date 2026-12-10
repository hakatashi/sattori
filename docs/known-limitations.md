# 既知の制約・今後の展開

Sattori の「まだできていないこと」「できているが条件付きであること」の一覧。
実装済みの機能を変更・拡張する前に、その領域に既知の落とし穴が無いかをここで確認する。
**詳細な根拠は各パッケージの README にあり、ここは索引を兼ねた要約**である。

`AGENTS.md` §6 から分離した（Issue #114）。常時ロードされる `AGENTS.md` に追記型の
情報を置かないための措置なので、**新しい制約が見つかったらここに足すこと**
（`docs/documentation-guidelines.md` §7）。GPU録画・倍速録画の詳細は
[`known-limitations-gpu-recording.md`](known-limitations-gpu-recording.md) に分けてある。

## 目次

- [1. 対応タイトルの拡大](#1-対応タイトルの拡大)
- [2. th20 固有の制約](#2-th20-固有の制約)
- [3. 録画品質の検証にまつわる制約](#3-録画品質の検証にまつわる制約)
- [4. 自宅サーバーワーカーの制約](#4-自宅サーバーワーカーの制約)
- [5. スケールにまつわる未検証事項](#5-スケールにまつわる未検証事項)
- [6. 濫用対策・管理画面の現状](#6-濫用対策管理画面の現状)
- [7. コスト推定の限界](#7-コスト推定の限界)
- [8. 訪問者アナリティクス集計の限界](#8-訪問者アナリティクス集計の限界)

## 1. 対応タイトルの拡大

現在の対応タイトルは th06・th06c・th06nc・th07・th08・th09・th10・th11・th12・th13・th14・th15・th16・th20・th128 の15本。

リプレイパーサー自体は th06〜th20 の大半に対応済みで、**残作業は録画対応**
（Wine 上での MOD 移植・実機検証）である。タイトルごとの状況は
[`worker/docs/titles/`](../worker/docs/titles/README.md)、個別の Issue は #13 配下（#73〜#86）を参照。

### th10「バグマリ」修正オプションは記録時設定を自動判別できない

th10（東方風神録）の既知バグ「バグマリ」（魔理沙Bのショット火力が一時的に異常上昇する）を
VsyncPatchで修正するかどうかは、記録リプレイと再生時で設定が食い違うとリプレイずれを
起こす（touhou-recorder reports/58）。この設定情報はリプレイファイルに含まれないため、
録画側では記録時の設定を自動判別できず、ページAの`th10BugfixMarisaB`オプション（既定
`false`）で利用者の自己申告に頼っている。**誤った申告のリプレイは依然としてデシンクしうる**
（判断の根拠は [`decisions/0036`](decisions/0036-th10-bugfix-marisab-self-report.md)、
`worker/docs/titles/th10.md`）。

### 倍速録画（2〜4倍速）の品質と未実装事項（Issue #288）

録画速度はタイトルごとの録画の段が決め、ユーザーは選べない（Issue #317、[`decisions/0066`](decisions/0066-recording-fallback-plan-as-config.md)）。
3倍速以上はキャプチャが律速して落ちフレームが増え、実時間で進む区間は等倍へ戻すと伸びる。
GPUの段は全タイトルで最後の段（フレーム同期のCPUの段を使い切ったときだけ来る、
[`decisions/0081`](decisions/0081-frame-sync-plan-for-th20-and-th06nc.md)）。実時間のCPU低速録画は廃止した。
リプレイが始まらなかった録画が`done`になりうる。詳細は
[`known-limitations-gpu-recording.md`](known-limitations-gpu-recording.md) §1。

### th06nc（東方紅魔郷: New Classic）は録画対応済み。フレーム同期（自宅→2xlarge帯→4xlarge帯）を優先し、GPUは最後の段

2026-11-23（Issue #390）から、自宅ワーカー→`.2xlarge`帯→`.4xlarge`帯（いずれもフレーム同期、MODがBC7を展開するCPU描画）
→GPU（実時間2倍速）の順（[`decisions/0081`](decisions/0081-frame-sync-plan-for-th20-and-th06nc.md)）。フレーム同期では、
実時間のCPU段で出ていたExtraの描画の間引きは起きない（遅くなるだけ）。実時間のGPUの段では、従来どおり
FpsMonitor・判定重複率に頼れない点に注意。1080p録画は廃止した
（[`decisions/0067`](decisions/0067-th06nc-cpu-slow-motion-and-drop-1080p.md)）。**th06nc を th06 として受け付けては
ならない**（マジックバイトが同じ`T6RP`）。本番相当のフル尺E2E検証・RVAの一部が未了。詳細は
[`known-limitations-gpu-recording.md`](known-limitations-gpu-recording.md) §2。

### th15（東方紺珠伝）は録画対応済み。フレーム同期（自宅→4xlarge帯→2xlarge帯）を優先し、GPUは最後の段

2026-11-22（Issue #390）からフレーム同期のCPUの段が先頭になった
（[`decisions/0078`](decisions/0078-frame-sync-plan-and-instance-type-verification-policy.md)）。以下は
それ以前の記述で、GPUの段（実時間の1倍速）にだけ当てはまる。GPU描画は原理的には必須でないが、Extraの処理落ちを避けるためGPUを優先していた。入力ポーリングは
GetDeviceState。このマシンではGPU描画経路を検証できない。詳細は
[`known-limitations-gpu-recording.md`](known-limitations-gpu-recording.md) §3。

### th13（東方神霊廟）は録画対応済み。フレーム同期で録り、GPUの倍速は未検証

ver1.00cの非Steam版で録る（Steam版はDRMで起動しない）。2026-11-22（Issue #390）からフレーム同期
（自宅→`.2xlarge`帯→`c7i.4xlarge`）で録る。以前の実時間方式でEC2の等倍に出ていた落ち（Extraで4.3%）は
フレーム同期では起きない（[`decisions/0080`](decisions/0080-frame-sync-plan-for-640x480-titles.md)）。
GPUの在庫が無くGPU描画・倍速は一度も検証できていない（#374）ので、GPUの段は入れていない
（旧計画は[`decisions/0070`](decisions/0070-th13-native-on-4xlarge-and-half-speed-on-2xlarge.md)、
[`worker/docs/titles/th13.md`](../worker/docs/titles/th13.md)）。

### th14（東方輝針城）は録画対応済み。フレーム同期のみでGPUの段は持たない

ver1.00bの非Steam版で録る。th15・th20と同じ1280x960なので、計画は自宅→`c7i.4xlarge`→`.2xlarge`帯（推定尺が長いと飛ばす）。
GPUインスタンスでの録画（実時間の倍速）は在庫の枯渇で一度も検証できていないので、GPUの段は入れていない
（[`decisions/0085`](decisions/0085-th14-frame-sync-plan-without-gpu.md)、[`worker/docs/titles/th14.md`](../worker/docs/titles/th14.md)）。
CPU描画の実時間の等倍は落ち4〜6%で使えない（touhou-recorder reports/103）ので、全段フレーム同期である。

### th16（東方天空璋）は録画対応済み。フレーム同期のみでGPUの段は持たない

ver1.00aで録る。th14と同じ1280x960・同じ計画（自宅→`c7i.4xlarge`→`.2xlarge`帯）で、GPUの段は検証できていないので入れていない。
段の`estimatedRealtimeFactor`（`TH16_FACTORS`）は実験ジョブでの実測（[`docs/reports/2026-11-30-th16-ec2-verification.md`](reports/2026-11-30-th16-ec2-verification.md)）。自宅の値はローカル実測で、自宅経由の本番録画は未確認。
スペルプラクティスの耐久時間切れは一覧画面のテンプレート照合で検知する
（[`decisions/0091`](decisions/0091-th16-frame-sync-plan-and-replay-list-detection.md)、[`worker/docs/titles/th16.md`](../worker/docs/titles/th16.md)）。
MOD統合テスト（`worker/tests/mod_integration/`）にはまだ登録していない（検証用の固定リプレイが無い）。

### th09はリプレイずれの事後検知が機能しない

th09（東方花映塚）はスコアのRVAが未特定のため、他タイトルが使うスコア突き合わせによる
デシンク事後検知（`JobRecord.desyncDetected`、§3参照）が動作しない。残機（life）の監視は
機能しているが、デシンクの検知手段としては弱い
（[`worker/docs/titles/th09.md`](../worker/docs/titles/th09.md)、touhou-recorder reports/68）。

## 2. th20 固有の制約

th20（東方錦上京）はタイトル固有の制約が多い。詳細は
[`worker/docs/titles/th20.md`](../worker/docs/titles/th20.md)。

- cfg / リプレイが `%APPDATA%/ShanghaiAlice/th20/` から読まれる（TH125以降のエンジン）。
- 1280x960 ウィンドウのため Xvfb の画面サイズが他タイトルと別。
- AWS 実機でのみフレームペーシングが崩れてリプレイが早回しになる（MOD の Present フックで是正）。
- **デシンクが頻発する**。有志製パッチ thprac をゲーム起動直後にアタッチすることで
  大半が解消した（touhou-recorder reports/50、Issue #105、
  [`decisions/0009`](decisions/0009-thprac-post-attach.md)）。**AWS 実機（EC2 Fleet）で
  アタッチが成立することはまだ確認できていない**（Issue #110）。
- EC2 候補インスタンスタイプは実機検証済みの `c7i.4xlarge` 1本のみで、他タイトルより
  Spot プールの分散が後退している（Issue #98）。

### ページAの「プレイ時に thprac を導入してほしい」という注意書きを消さないこと

ワーカーがやっているのは**「再生側」の対処**であり、記録時に既に壊れたリプレイは
原理的に直せない（主因の ANM 再利用バグは「プレイ中」に発火するため）。
ページAの注意書きはこの理由から継続しているので、**ワーカー側が thprac 対応済みで
あることを根拠に消さないこと**。詳細と根拠は
[`decisions/0009`](decisions/0009-thprac-post-attach.md)「補足: 録画側の thprac では
直せないずれがある」と [`apps/web/docs/upload-form.md`](../apps/web/docs/upload-form.md) §1.1。

## 3. 録画品質の検証にまつわる制約

### 重複フレーム率の自動チェックは30秒のスポットしか見ていない

`recording.ffmpeg.measure_duplicate_rate` は**録画開始15〜45秒の30秒間しか測っていない**
ため、録画の途中で起きる劣化を取りこぼす（§4 の劣化した回も 6.9% で閾値を通過したが、
実際には全編にわたって1〜2秒の処理落ちが散発していた）。

この値をタイトル間・環境間で比較する際は「全編の代表値ではない」ことに注意すること
（Issue #93）。この点は作業中に常に効いてくるため `AGENTS.md` §3 にも要約を置いてある。

さらに、**重複フレーム率は「フレーム内容が完全に同一のまま複数回キャプチャされる」
現象しか検出できず、背景アニメーション等が常に変化し続けるタイトルでは「ゲーム全体の
進行が実時間に対して間延びする」タイプの処理落ちを見逃す**。th12（東方星蓮船）の
インスタンスタイプ実機検証（touhou-recorder reports/67）で、重複フレーム率0.6%という
「良好」に見える結果の裏で、リプレイの`frameCount`（60fps基準の理論尺）と実測プレイ
時間を比較すると理論尺超過+2.11%という深刻な処理落ちが隠れていた実例が見つかった。
**録画品質の評価には重複フレーム率だけでなく理論尺との比較も必ず併用すること**
（`worker/docs/titles/th12.md`）。

逆方向の誤りにも注意が必要で、**局所的に重複フレーム率が高くても、実際には処理落ちで
ないことがある**。th12のm7i.2xlarge実機検証（2026-09-01、
`docs/reports/2026-09-01-th12-2xlarge-instance-group-verification.md`）で、1面開始直後の
低モーション演出区間（背景アニメーションのみで動きが少ない）がたまたま録画開始
15〜45秒のスポット計測窓に重なり、重複フレーム率が12.7%（他インスタンスは0.1〜0.6%）
まで跳ね上がった事例が見つかった。秒単位で生存フレーム数を再集計すると、特定の瞬間に
重複が集中する「処理落ち」特有のパターンではなく、1〜2フレーム単位の軽い重複が全体に
薄く分布しているだけと判明し（プレイ本編全体では50%未満に落ち込む秒は0秒）、目視でも
処理落ちは確認できなかった。**単発の高い重複フレーム率だけで「処理落ちしている」と
断定せず、秒単位の生存フレーム再解析（`mpdecimate,showinfo`）と目視確認を併用すること**。

**フレーム同期キャプチャの録画では、この制約は成り立たない**(Issue #389、
[`decisions/0077`](decisions/0077-worker-frame-sync-recording-path.md))。重複フレーム率の判定自体を使わず、
**全編のフレーム数**(MODが書いた数 == 動画 == 音声)と**理論尺との比較**(短い側-30%・長い側+10%)で判定する。取りこぼしが
原理的に起きず、スポット計測が見逃していた「録画の途中で起きる劣化」も、フレーム数の不一致か尺のずれとして
現れる。**ただし理論尺の許容は粗い**: ゲーム全体の進行が間延びする処理落ちはフレーム同期では起きないので
問題にならないが、リプレイが途中で止まる/別の場所で終わるような異常を検出する値である。
**許容を超えても失敗にはせず、再生区間が3秒以上あれば警告付き(`desyncDetected`)で配信する**
([`decisions/0082`](decisions/0082-framesync-duration-mismatch-is-warning-not-failure.md))。
`CAPTURE_MODE`が無い実時間の経路(GPUの段)には、この節の制約が引き続き当てはまる。

### デシンクの自動検知は録画後のスコア突き合わせのみ

Issue #103 で、MOD が1秒間隔で出すゲーム内スコア（`mods/monitor/score_monitor.*`）と
リプレイファイルの記録スコア（`replayInfo.score`）を録画成功直後に突き合わせる検証を
実装した（`worker/recording.modlog.check_replay_desync()`）。不一致を検知しても
**自動リトライ・失敗扱いはせず**、`JobRecord.desyncDetected` に記録してユーザーへ
注意書きを出すだけに留める（判定の信頼性が高くないため。MOD が RVA 直指定で読む
ゲーム内部の生値に基づく判定で、ゲームデータのバージョンが変われば無意味な値になりうる）。
ただし**期待スコアが正であるにもかかわらず最後までスコアが 0 のままだった場合**（メニュー操作を
取りこぼしてリプレイが始まらず、画面静止で早期終了したケース、Issue #324）は、リプレイが再生されて
いないことが確実であるため、警告付き配信にはせず録画試行を破棄して自動リトライする
（`worker/recording.modlog.is_score_zero()`）。

判定は「録画中に記録されたスコアの推移のどこかに、リプレイの記録スコアとちょうど
一致するサンプルがあるか」で行う（末尾サンプルだけを見ない）。リプレイ終了直後の
MODログには、グレイズも同時に壊れるゴミ値と、グレイズは正常のままスコアだけ壊れる
ゴミ値の両方のパターンが観測されており（後者は前者向けのグレイズ上限フィルタでは
弾けない）、後から何が起きようと最初に記録スコアへ到達した時点を一致の証拠として
扱うことでどちらのパターンにも頑健にしてある
（2026-08-25、[`reports/2026-08-25-th07-score-monitor-fix.md`](reports/2026-08-25-th07-score-monitor-fix.md)）。

なお、当初は th07（Sattori が配布する `ver 1.00b` の th07.exe）だけ検証済みの RVA が
通用せずスコア監視を無効化していたが、ゲームデータのバージョン差によるものと判明し、
上記の修正で当時対応していた5タイトルとも動作確認済み。その後追加した th10・th12 も
別途 RVA を特定し実機確認済み
（`worker/mods/th10_replay_autoplay/dllmain.cpp`・`worker/mods/th12_replay_autoplay/dllmain.cpp`、
touhou-recorder reports/57・62）。

なお、原因が特定できた偽陽性だけは一致とみなす（最終ステージのステージ記録のスコアとの一致、最大値が記録を
0.3%以内で下回るだけの場合。[`decisions/0086`](decisions/0086-desync-check-tolerates-known-false-positives.md)）。
**th20で記録者がthpracの「PIVオーバーフロー抑制」を使っていたリプレイは、まだ偽陽性になる**
（[報告書](reports/2026-11-24-desync-false-positive-investigation.md) §4.2・§5 P4）。

**th09だけはこの事後検知が機能しない**。thprac(`thprac_th09.cpp`)にスコア表示/編集UIが
無く、実機でのメモリ全域スキャンを尽くしてもスコアのRVAを特定できなかったため
（touhou-recorder reports/68）、`ScoreMonitorConfig.scoreWidth=0`でスコア読み取り自体を
無効化し、P1残機（life）のみを監視している（[`worker/docs/titles/th09.md`](../worker/docs/titles/th09.md)）。
th09のジョブは`JobRecord.desyncDetected`が常にnull（検証不能）になる。

### タイムアウト打ち切りは警告付き配信に留まる(Issue #161)

リプレイ終了検知（テンプレート照合・画面静止）が働かず録画時間の上限で打ち切られた
場合（`worker/recording.pipeline.attempt_recording()`の`classification == "timeout"`）、
以前は成功と全く同じ扱いで `status=done` になり、リプレイ終盤が欠けた動画が完成品と
して配信されていた。現在はこの打ち切りを`JobRecord.timedOut`に記録し、`desyncDetected`
（上記）と同じ警告UIで注意書きを出す（両方trueなら並べて表示）。ワーカーのログにも
`WARNING:`接頭辞で残す。

**ただし対処は警告表示のみで、自動リトライ・失敗扱いはしない**。2026-08-24に自宅
ワーカーで確認された実例では、電源断からの復帰後にゲームが約6割の速度でしか動かず、
60分回してもリプレイ終端に届かなかった。このときのfps低下はサーマルスロットリング
（Issue #162）が原因と判明し、CPUクーラー換装で解消済み（PR #180、
[`reports/2026-08-26-th20-post-cooler-replacement-verification.md`](reports/2026-08-26-th20-post-cooler-replacement-verification.md)、
2026-08-26に実測で確認）。ただし**タイムアウト打ち切りの検知・警告自体はこの原因に
限定した対処ではなく残す**——冷却以外の要因（ホストの他負荷競合等）でゲーム内進行が
遅れるケースを排除できないため。

### 配信版のカットは終了側に最大1ポーリング分の静止画面が残る(Issue #266)

配信版はリプレイ再生区間だけにカットしている（[`decisions/0059`](decisions/0059-cut-range-decided-by-recorder.md)）。
終了位置は終了検知の連続一致が始まった**ポーリング時刻**なので、実際に画面が止まって・
選択画面に戻ってから最大1ポーリング間隔（等倍で2秒、倍速録画ではゲーム内時間で同じ2秒）ぶんの
静止画面・選択画面が末尾に残る。開始位置はMODログの行から決めるため、該当行の文言が
`sequence complete`直前の最後の`Step N:`行を再生確定キーとみなすので、この並びを守らないMODでは
先頭が正しくカットされない（`modlog.find_replay_start_epoch()`）。タイムアウト・画面固着で
打ち切った録画は末尾をカットしない（どこまでがリプレイか分からないため）。

### GPUワーカーのWineクラッシュは検知できるが、AZ差の原因は未特定(Issue #267)

録画中にゲーム本体がWine上でクラッシュすると、フリーズした画面を画面静止検知が誤って
「リプレイ終了」と判定し、途中で切れた動画が`done`として配信されていた。現在は
`wine.log`に現れる`Unhandled`を検知して`classification="crashed"`とし、破棄して
リトライする（[`decisions/0054`](decisions/0054-detect-wine-crash-via-wine-log-not-duration-ratio.md)）。
**理論尺比（録画時間÷リプレイ推定時間）による異常検知は使っていない** ——
デシンクと原理的に区別できず、回復不能なデシンクに対して無駄なリトライを消費し、
価値のある途中までの動画をユーザーへ届けられなくなるため。

**ただしクラッシュがなぜ起きるのかは分かっていない**。本番のGPU(`g6f`)ジョブを
AZ別に層別すると`eu-south-2a`は6件中4件がクラッシュしたのに対し`eu-south-2b`は
16件中0件で（Fisher正確検定 p=0.0021）、一時`eu-south-2a`をFleet候補から除外していた
（[`decisions/0055`](decisions/0055-exclude-eu-south-2a-from-gpu-fleet.md)）。しかし
除外後も`eu-south-2b`単独でクラッシュが発生し続けたのに対し、除外の副作用（`g6f`系の
Spot枯渇による起動失敗）が実害化したため撤回した
（[`decisions/0057`](decisions/0057-revert-eu-south-2a-gpu-exclusion.md)）。**AZ差の
機序は依然未特定**で、Wineクラッシュ自体への対策は`wine.log`検知＋リトライ以外にない。

検知手段の比較は
[`reports/2026-09-19-th15-wine-crash-detection-verification.md`](reports/2026-09-19-th15-wine-crash-detection-verification.md)
に実測で残してある（プロセス生存監視・プロセスstate監視・`winedbg`出現監視はいずれも
2つのクラッシュ形態の一方しか検知できない）。なお再現実験はNVIDIA GPUを持たない
マシンでCPU描画（Xvfb+llvmpipe）により行ったため、**GPU固有のクラッシュ形態が他に
ある可能性は排除できていない**。

## 4. 自宅サーバーワーカーの制約

自宅サーバーワーカー（Issue #49）は実装済み。開発マシンでフル尺の実機録画を1並列・
2並列とも完走することは確認済み（詳細は
[`reports/2026-08-09-home-worker-parallel-recording.md`](reports/2026-08-09-home-worker-parallel-recording.md)）。

**自宅ワーカーへオファーされるのは、録画の段に自宅の段（`kind: "home"`）を持つタイトルだけ**
（`recordingPlan.ts`、[`decisions/0079`](decisions/0079-home-worker-accepts-frame-sync-gpu-titles.md)）。
全15タイトルがフレーム同期（Epic #399）の自宅の段を持つ。th06nc・th15・th20のようにGPU描画が望ましいタイトルも、
フレーム同期なら自宅のCPU描画で品質を落とさず録れる（遅いだけ。th20は0.6倍速前後、th06ncは0.9倍速前後）。
th20の低速録画の2並列ハング（#179）は実時間のCPU低速録画の話で、フレーム同期のth20は#389で2並列を完走した。
本番の自宅経由の再現確認は未了（[`decisions/0081`](decisions/0081-frame-sync-plan-for-th20-and-th06nc.md)）。

### 未検証の経路

**claim 競合・claim 取り消し・オファー経由の E2E（AWS を通した割り当て）は未検証**で、
これらは PR のデプロイ後に確認する必要がある。

### claim の取り消しは二段構えで守っている

NAT 配下のデーモンには通知が届かないため、取り消しの捕捉は能動的な確認
（`touchClaim`・オファー再出現の検知）しか手段が無く、**気づく前にコンテナが完走する窓が
必ず残る**。そこでジョブレコード側に拒否票 `stopRequestedAt` を持たせ、ワーカーの status
書き込み（`worker/status.py`）を条件付き更新で弾く。停止したジョブが `done` へ戻り完了
メールが飛ぶ、という最悪の結果はこちらで止める設計になっている（`home-worker/README.md` §3）。

### 録画品質は並列度そのものよりCPU温度とホストの他負荷に依存する

**これはフレーム同期の段には当てはまらない**（Issue #390）。フレーム同期はゲームの時計を仮想化するので、
CPU温度・ホストの他負荷・並列度は**録画の速度にだけ**効き、画質（取りこぼし）には出ない。自宅ワーカーが
フレーム同期の段で録る限り、温度で処理落ちを心配する必要は無い（遅くなるだけ）。以下の実測は
実時間方式（フレーム同期への切り替え前）の話で、まだ実時間の段で録るタイトルに当てはまる。

開発マシン（Ryzen 7 5700X、8コア16スレッド）での実測
（[`reports/2026-08-09-home-worker-parallel-recording.md`](reports/2026-08-09-home-worker-parallel-recording.md)）:

- 録画中の CPU 温度は1並列で Tctl 中央 80.8℃、2並列で**中央 91.0℃・最大 93.8℃**
  （Tccd 最大 99.2℃）。5700X の最大動作温度は 90℃ なので、**2並列の録画中は常時
  サーマル上限に張り付いている**。
- ホストが他の作業で忙しかった回（ldavg 11〜27、`%nice` 4.7〜6.8%）だけ、ffmpeg が
  取りこぼしたフレーム（`dup`/`drop`）が 318〜495 枚に達し、1〜2秒の目に見える処理落ちが
  複数回発生した。同じ2並列でもホストが空いていれば `dup=3`/`drop=0` で、1並列
  （`dup=2`）とほぼ同一だった。
- 再現する2並列の影響は限定的で、録画開始15〜45秒の重複フレーム率が 0.4%→7.2% に
  上がる程度（録画の総時間は変わらない）。

つまり**「何並列まで大丈夫か」は固定の数字では決まらない**。冷却状態と、その時ホストで
他に何が動いているかで変わる。`HOME_WORKER_LOAD_THRESHOLD`（新規 claim を止める閾値）は
この意味で効くが、**走り出した録画の劣化は防げない**ことに注意。

### 録画処理がハングした場合の後片付けは頑健化済みだが、外側の保険は手動運用に留まる(Issue #186)

`worker/recording/process.py` の `kill_wine_and_wait()` は、ゲームプロセスがD state
(カーネルレベルで割り込み不可能)に陥り `wineserver -w` が60秒でタイムアウトしても、
WINEPREFIX配下の残存プロセスをSIGKILLするフォールバックで後片付けを完了できるように
なった。`_record_with_retry()` の各試行も想定外の例外を捕捉し、後片付け後に次の試行へ
進めるようにした(2026-08-27のホストsystemdハングインシデント、
[`reports/2026-08-27-wine-cleanup-hang-incident.md`](reports/2026-08-27-wine-cleanup-hang-incident.md)
を参照)。

これで**本番のDocker経路・`worker/README.md` §11のベアメタル直接実行のいずれでも、
録画スクリプト自身がハングを検知できるケースでは確実にWineプロセスを終了できる**ように
なった。一方で、**ハング自体を検知できない未知の経路(録画スクリプトのPythonプロセス自体が
固まる等)への保険はコード側では実装しておらず**、ベアメタル直接実行時は利用者が
`timeout --kill-after=` 等のOSレベルの強制終了ラッパーを併用する運用でしか担保していない
(`worker/README.md` §11)。本番のDocker経路はコンテナがジョブ完了後に破棄されるため、この
経路は実害が無い。

### タイトル資産キャッシュは旧世代が最大6時間残る(Issue #104)

自宅ワーカーの `HOME_WORKER_TITLE_ASSETS_CACHE_DIR`（`worker/README.md` §8、
[`decisions/0040`](decisions/0040-home-worker-title-assets-cache.md)）は、単体テストに加えて
実機（本番のタイトル資産バケット・本番ワーカーイメージ、root権限で動くコンテナからの
bind mount越しの読み書き）でも動作確認済み（初回ダウンロード→展開→2回目以降のキャッシュ
再利用まで一通り確認、th06で約89秒→約1秒に短縮）。ただし**自宅ワーカーデーモン自身の
`docker run`経由でのマウント・環境変数受け渡しを、実際のジョブ(claim〜録画〜完了通知)
を通して確認したわけではない**(この検証は擬似S3クライアントを直接呼び出す形で行った)。
また、タイトル資産の更新（`upload-title-assets` skill）後も、削除を経過時間ベースの
保守的な判断にしているため**旧世代のディレクトリが最大6時間残り、その間はディスクを
二重に消費する**（世代あたり数百MB〜1GB程度。詳細は`decisions/0040`「決定」節）。

## 5. スケールにまつわる未検証事項

複数 EC2 同時起動時の負荷検証は未実施。1インスタンス=1ジョブ分離のため問題ないと
推測しているが、実運用規模拡大時は要注意。

eu-south-2 移設により EC2 Fleet の Spot キャパシティプール数が us-east-1 運用時より
後退している（詳細は [`decisions/0001`](decisions/0001-region-eu-south-2-ses-us-east-1.md)・
[`decisions/0016`](decisions/0016-ec2-fleet-instance-type-diversification.md)）。起動失敗率が有意に悪化していないか移設後しばらくは監視すること。

GPU（g6f.2xlarge）は eu-south-2 で長期的に枯渇しており、容量不足時だけ eu-north-1 で起動する
（[`decisions/0061`](decisions/0061-gpu-capacity-fallback-to-eu-north-1.md)）。ただし次の制約がある。

- **eu-north-1 の G 系 Spot クォータは 8 vCPU のまま**（2026-10-11 時点。サポートは 32 へ
  引き上げたと回答したが、適用されているのは On-Demand 枠のほうだった疑い）。訂正されるまで、
  フォールバック先で同時に動かせるのは g6f.2xlarge 1台だけ。
- eu-north-1 にも余裕は無い（1a は取れず 1b 頼み、[`reports/2026-10-11`](reports/2026-10-11-gpu-capacity-eu-south-2-vs-eu-north-1.md)）。
  **GPUの段は全タイトルで最後の段なので、両リージョンとも枯渇し、
  先のCPUの段も使い切っていれば、待たずに`capacity_exhausted`で失敗する**
  （[`decisions/0063`](decisions/0063-spot-capacity-shortage-is-permanent-within-a-job.md)・[`0064`](decisions/0064-cpu-slow-motion-and-g6-fallback-on-gpu-shortage.md)）。回復までの
  実績は中央値約13時間で、ユーザーが時間をあけて再投入するしかない。CPU系ジョブも全段の枯渇で
  同じように失敗するが、2026-09-20〜11-04のログでは発生していない。
- ジョブの中で容量不足になったリージョンは、そのジョブでは回復しても使わない（Spot中断後のリトライを含む）。
  Spot中断後に残りのリージョンも枯渇していれば失敗する。
- GPU 台帳（[`decisions/0056`](decisions/0056-gpu-vcpu-lease-and-queue.md)）は両リージョン合計で
  32 vCPU の1本のまま。リージョン別のクォータは見ていない。
- タイトル資産のレプリカ（[`decisions/0062`](decisions/0062-gpu-fallback-region-local-output-and-title-assets.md)）は
  S3 レプリケーションで非同期に複製される。**資産を差し替えた直後の数分間は、フォールバック先の
  ワーカーが旧資産を読みうる**。複製の完了を待たずにリプレイを流さないこと（`upload-title-assets` skill）。
- リトライでリージョンが変わり、別リージョンのチェックポイントから再開する経路は単体テストでしか
  確かめていない（本番で意図的に起こす手段が無い）。

## 6. 濫用対策・管理画面の現状

濫用対策（Issue #14）はメールアドレス単位のレート制限（`apps/api/src/rateLimit.ts`、
Issue #9）に加え、月間コストガード・キルスイッチ（`apps/api/src/settings.ts`・
`costGuard.ts`、`/admin/settings`）を実装済み。

IP 単位のレート制限・reCAPTCHA 等の追加 bot ゲートは、**メールアドレスによる認証が既に
強力な濫用抑止として機能しているため見送っている**（過剰と判断。判断の根拠と採らなかった
選択肢は [`decisions/0007`](decisions/0007-no-ip-rate-limit-no-recaptcha.md)）。

管理画面（Issue #51）はジョブ一覧・詳細・ダウンロード導線・worker の CloudWatch ログ表示
（Issue #58）・ジョブの緊急停止/再実行（Issue #59）・コスト推定と日次/週次/月次集計
（Issue #60）・訪問者アナリティクス集計（Issue #149、下記 §8）・キルスイッチ/月間
コストガード設定（Issue #14）まで実装済み。

## 7. コスト推定の限界

**コスト表示は推定値であって請求額ではない**（`packages/shared/src/cost.ts`、単価は
`docs/research/aws-region-cost-analysis.md` の eu-south-2・2026-08-03 時点）。この点は作業中に
常に効いてくるため `AGENTS.md` §3 にも要約を置いてある。

- リージョンや候補インスタンスタイプを変える場合は**単価定数も併せて見直すこと**。
  GPU系（`g6f.2xlarge`、全タイトルの最後の段・倍速録画、Issue #241・#82・#288）はCPU系とは全く異なる価格帯
  （`gpu`、暫定値$0.08/h。`g6.2xlarge`は`gpuFull`、$0.40/h）を別枠で持つ（`FALLBACK_SPOT_PRICE_USD_PER_HOUR`）。
- 自宅ワーカー（Issue #49）が処理したジョブは EC2/EBS/IPv4 の課金が発生しないため 0 で
  計上する（自宅の電気代・回線費は AWS の請求に現れず按分する意味も無いので一切計上しない）。
- リトライで試行ごとにワーカー種別が変わったジョブの推定は過少になる（Issue #94）。
- GPU の容量不足フォールバック（eu-north-1、Issue #296）で動いたジョブのうち、一次リージョンの
  バケットを使ったものには**リージョン間転送料**（`interRegionTransfer`、$0.02/GB）を計上する。
  Issue #313 以降はフォールバック先の出力バケット・タイトル資産レプリカを使うので、
  `outputRegion`・`titleAssetsRegion` が `workerRegion` と一致するジョブは 0 になる。それより前の
  ジョブは、ワーカーが記録したタイトル資産・生動画チェックポイントのサイズと出力サイズの合計で、
  未記録なら概算値で補う。`workerRegion` は最後の試行のリージョンしか持たないため、**試行ごとに
  リージョンが変わったジョブでは転送料が不正確**になる（別リージョンのチェックポイントの読み戻し・
  重複ダウンロードは数えない）。ECR レプリケーション・AMI スナップショット・タイトル資産レプリカの
  固定費（月$1〜2）はジョブに配分できず計上していない。
- 管理画面は USD / 円を切り替えて表示できるが、**円換算は固定レート定数**
  （`USD_TO_JPY_RATE`、2026-08-03 時点）による概算で、計算・API 応答はすべて USD のまま
  （換算は表示の直前だけ）。
- CloudFront の無料枠（1TB/月）は月1000録画でほぼ使い切る水準にあり、超えた時点で
  リージョン差など一瞬で吹き飛ぶ規模の課金が始まる（`docs/research/aws-region-cost-analysis.md` §6）。
  管理画面のコストページで枠の消化率を監視できるようにしてある。

## 8. 訪問者アナリティクス集計の限界

管理画面の訪問者アナリティクス（`GET /admin/analytics`、Issue #149）は次の制約を持つ。
詳細な設計判断は
[`decisions/0029`](decisions/0029-analytics-aggregation-daily-only-uniques.md)。

- **ユニーク訪問者数は日単位でしか意味を持たない**。ハッシュ化訪問者ID
  （`visitorHash`）のsaltが日次ローテーションのため（`decisions/0026`）、複数日を
  選んだときの合計値（`totals.uniqueVisitorDays`）は「日別ユニーク数の単純合計」で
  あり、同一人物が複数日訪れた分の重複は排除できていない。週次/月次の「真の」ユニーク
  訪問者数は現状の設計では算出できない。
  - **粒度は日次固定で、コスト集計のような週次/月次への切り替えは提供していない**
    （`decisions/0029`）。
- 集計対象の期間は既定30日・上限90日（`ADMIN_ANALYTICS_MAX_DAYS`）。それより長い
  期間を一度に見たい場合は現状UI・APIとも非対応（`AnalyticsEventsTable`のTTLは180日
  なのでデータ自体は残っているが、集計エンドポイントが読みに行かない）。
- 属性別の内訳（ページ・参照元・国等）は件数上位10件
  （`ADMIN_ANALYTICS_BREAKDOWN_LIMIT`）のみを返す固定値で、ロングテールは見えない。
