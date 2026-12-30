# 0103. th18は公開パッチを自前で当てたカンスト解除版の実行ファイルで、thpracを併用して録画する

- **状態**: 有効
- **決定日**: 2026-12-30
- **対象**: worker / packages/shared / docs
- **関連**: Issue #86、[`0101`](0101-th17-score-uncap-exe-and-frame-sync-plan.md)・
  [`0087`](0087-spell-practice-timeout-replay-list-detection.md)、
  [`docs/reports/2026-12-30-th18-local-verification.md`](../reports/2026-12-30-th18-local-verification.md)、
  [`docs/reports/2026-12-30-th18-ec2-verification.md`](../reports/2026-12-30-th18-ec2-verification.md)

th18（東方虹龍洞 ver1.00a）は`th18_score_uncap.exe`で録画する。このファイルは配布されていないので、
**`scripts/build-th18-score-uncap.py`で無印の`th18.exe`から作る**。
リプレイ再生の不具合を避けるため、thpracをアタッチする。

## 背景

無印のth18はスコアが9,999,999,990点で頭打ちになる。th17（[`0101`](0101-th17-score-uncap-exe-and-frame-sync-plan.md)）と同じく
解除版が要るが、th17と違って適用済みの実行ファイルが配布されておらず、公開されているのはthcrap形式のパッチの定義
（「Unconnected Marketeers - Counterstop Removal Patch by 32th System」、
<https://github.com/32th-System/crap/blob/master/score_uncap/th18.v1.00a.js>）だけである。

また、thprac無しで録ったExtraのリプレイ（`88376`）は、ボス戦の途中でずれた（記録80億点に対して17億点）。ゲーム本体には、
Extraのショップの後に経典カードの倍率が、面の切り替えでムカデカードの倍率が、再生時だけ戻ってしまう不具合がある。

## 決定

- **パッチを実行ファイルへ静的に当てる**。上限の即値29か所の書き換えと、面の切り替えの修正（関数1つ・呼び出し2か所）。
  スクリプトは入力と出力のSHA-256を確かめ、違えば止まる。
- **定義は取捨選択せずにすべて当てる**。
- **thprac（`thprac.v2.3.1.1.exe`）を後付けでアタッチする**（[`0009`](0009-thprac-post-attach.md)の仕組み）。
- **最後の面のクリアボーナスはMODが足し、thpracの同じ処理は通らないようにする**
  （`worker/mods/th18_replay_autoplay/replay_clear_bonus.cpp`）。
- **無印でカンストしたリプレイの判定、録画の段、終了検知の方式はth17と同じ**（`UNCAPPED_GAME_SCORE_CAPS`、
  `frameSync1280Plan(TH18_FACTORS)`、画面静止と一覧画面の照合）。

## 根拠

- 面の切り替えの修正が無いと、リプレイ再生は面の始めに記録された開始時スコア（無印では上限で頭打ち）へ戻る。
  即値の書き換えだけでは、カンストしたリプレイの点数が面ごとに巻き戻る。
- 静的に当てれば、起動の仕組み（`withdll.exe`によるMODの注入）がほかのタイトルと変わらない。
- thprac付きで録り直した`88376`は記録スコアに一致した。
- ゲーム本体は再生時だけクリアボーナスを足さない。thpracは足すが、そのあと9,999,999,990点へ切り詰める（thpracの画面で
  上限解除を有効にしたときだけ切り詰めない。設定ファイルでは有効にできない）うえ、スペルプラクティスにも余分に足す。
  足さないままだと、点数の低いリプレイでは差がずれ検知の許容（0.3%）を超える。
- 書き換える29か所の元の値は、すべて想定どおり上限（またはその+1）だった。
- 一覧画面は静止判定のMADが3〜4で、閾値2.0を下回らない。照合が無いと、耐久の時間切れのリプレイは時間の上限まで録り続ける。

## 採らなかった選択肢

- **無印の`th18.exe`で録画する**: 100億点を超えるリプレイで画面の点数が誤ったものになり、ずれ検知も誤る。
- **thpracの再生の修正だけを自作MODへ移す**: 直している箇所が多く、追随のコストが釣り合わない（[`0009`](0009-thprac-post-attach.md)）。
- **無印の実行ファイルのまま、thpracの上限解除を使う**: 画面の操作でしか有効にできず、公開パッチとは別の実装になる。
- **thcrapを同梱して起動時に当てる**: MODの注入と起動の経路が二重になり、WINEPREFIXに入れるものも増える。
- **Cランタイムの定数4か所（`0x97937`・`0x98515`・`0xa4248`・`0xaee78`）を除く**: th17では配布元が同種の箇所を後に
  削除している（[`0101`](0101-th17-score-uncap-exe-and-frame-sync-plan.md)）。th18の公開パッチには残っており、
  録画に影響も見つかっていないので、公開された定義との一致を優先した。
- **面の切り替えの関数を新しいセクションに置く**: 20バイトで足り、`.text`の末尾の余白に収まる。

## 影響範囲

- 上限に達した後のずれは検知できない（th17と同じ）。
- ゲーム本体のバージョンが変わったら、パッチのアドレスとスクリプトを見直す。
- `worker/record_th18.py`・[`worker/docs/titles/th18.md`](../../worker/docs/titles/th18.md)・`packages/shared/src/recordingPlan.ts`。
