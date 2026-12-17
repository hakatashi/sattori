# 0092. ゲームの公式アップデートには、Steam の buildid 監視・パースエラーのアラーム・`unknown_version` の3つで気づく

- **状態**: 有効
- **決定日**: 2026-12-18
- **対象**: packages/replay-parser / packages/shared / apps/web / apps/api / infra / .github/workflows
- **関連**: Issue #469、PR #467（th06nc v1.0.8 対応）、Issue #468

録画対応タイトルの公式アップデートでリプレイ形式が変わったとき、利用者から連絡が来る前に
気づくための仕組み。Steam の buildid の変化を GitHub Actions で見張り、パースエラーの急増と
未知の版番号の発生を運用アラートで知らせ、未知の版番号は画面でも「まだ対応していない」と
表示する。**th06 系の版番号表（`VARIANTS_BY_VERSION`）に無い値を原作 th06 として読む
フォールバックへ戻さないこと** —— 戻すと今回と同じく、新しい版が `corrupt` に紛れて見えなくなる。

## 背景

th06nc v1.0.8 が 2026-12-10 に Steam で配信されたが、PR #467 で対応するまで約1週間、
v1.0.8 のリプレイがパースエラーになり続けた。原因は2つ:

1. 公式の更新を見張る仕組みが無かった。
2. パースエラーは `parse_error` ビーコンで記録されていたが、アラームが無く、中身からも
   新しい版だと分からなかった。replay-parser は版番号表に無い T6RP の版番号（v1.0.8 は
   `0x0200`）を原作 th06 として読むため、`corrupt`（`game: null`）として記録されていた。

本番の `parse_error`（2026-08-23〜12-18、72件）を集計すると、`corrupt` は 12-11 以降に集中
していた一方、**同じ訪問者が数分で5〜7回再試行する**ため件数は膨らみやすく、平常時（〜12-10）
でも1日7件の日があった。訪問者単位で見ると、平常時は `corrupt` が出た日でも1日1人、v1.0.8 の
件では 12-15・12-16 に1日2人になっていた。

## 決定

1. **Steam の buildid 監視**（`.github/workflows/steam-build-watch.yml`、`scripts/steam-build-watch/`）。
   1日4回、api.steamcmd.net から公開ブランチの buildid を取り、`known-builds.json`（確認済みの値）と
   違えば `sattori-dev` に Issue を作る。Issue のタイトルに buildid を含め、同じタイトルの Issue が
   （閉じたものを含めて）あれば作らない。お知らせ（`ISteamNews/GetNewsForApp`）は判定に使わず、
   直近3件を本文に添付する。取得に失敗したら「取得できない」Issue を（開いたものが無ければ）作り、
   実行を失敗で終える。確認済みの値は、更新を検証した PR で人が書き換える（`verify-game-update` skill）。
   対象は th06nc（4659620）・th06c（4924840）・th20（3671710）。
2. **`unknown_version`**（replay-parser 1.4.0）。T6RP の版番号を表で引き、無ければ
   `ReplayUnknownVersionError` → エラーコード `unknown_version`（`magic`・`formatVersion` 付き）を返す。
   原作 th06 の `0x0100`/`0x0101`/`0x0102` は表に明示した。`corrupt` にも既知のマジックを付ける。
   画面は「このバージョンのゲームで保存されたリプレイにはまだ対応していません」と表示し、
   `parse_error` ビーコンにマジックと版番号を足して、管理画面のアナリティクスに
   「パースエラーの形式・版番号」の内訳を出す。
3. **アラーム**（`infra/lib/sattori-stack.ts`）。`POST /beacon` の Lambda が Embedded Metric Format で
   名前空間 `Sattori` に2つのメトリクスを出す（`apps/api/src/parseErrorMetrics.ts`）。
   - `ReplayParseErrorVisitors`: `corrupt`/`unknown_version` を出した訪問者を、ハッシュ化訪問者ID
     ごとに UTC 日で1回だけ数える（`SettingsTable` への条件付き書き込みで重複を除く）。
     **1日（期間 86400 秒）で2以上**で `ReplayParseErrorVisitorsAlarm` が発報する。
   - `ReplayUnknownVersionErrors`: `unknown_version` の件数。**1時間で1以上**で
     `ReplayUnknownVersionAlarm` が発報する。
   どちらも既存の運用アラート SNS（eu-south-2）へ流す。初動は `docs/runbooks/ops-alerts.md`。

## 根拠

- お知らせだけでは判定できない: v1.0.8 のお知らせは `patchnotes` タグが無くセール告知と兼用、
  9/24 の更新告知には版番号が無く、th06c・th20 のストアページにはお知らせが0件（th06c の更新は
  th06nc のお知らせで告知される）。buildid はビルドを上げるたびに必ず変わる。
- 確認済みの値をリポジトリの JSON に置くのは、「どの版まで検証したか」がコードと一緒に残り、
  検証の PR で更新する運用にできるため。Issue のタイトルでの重複判定だけだと、検知の Issue を
  閉じた後にどの buildid が基準か分からなくなる。
- 訪問者単位・2人以上という閾値は、上記の本番実績で平常時の誤検知が0件、v1.0.8 の件では
  配信の5日後（12-15）に発報する水準。実際に気づいたのは7日後だった。`unknown_version` の
  アラームは、次に th06 系の版番号が変わったときには最初の1件で発報する。
- EMF はログを1行書くだけでメトリクスになり、`PutMetricData` の権限も API 呼び出しも要らない。
  ディメンションを付けないのでメトリクスは2つで済む。アラームは eu-south-2 が4→6個、us-east-1 の
  2個と合わせて8個で、Free Tier（10個）に収まる（[`0027`](0027-lambda-alarms-account-wide-not-per-function.md)）。

## 採らなかった選択肢

- **お知らせ（`GetNewsForApp`）で判定する**: 上記のとおり更新とお知らせが対応していない。
- **SteamCMD の匿名ログイン・npm `steam-user` で PICS を直接読む**: 第三者サービスに依存しないが、
  匿名で buildid が取れるかが未検証で、Actions に SteamCMD を入れる手間もある。api.steamcmd.net が
  使えなくなったらこちらへ切り替える（取得失敗は Issue で分かる）。
- **前回値を Actions の変数に保存する**: 書き換えに `variables` の書き込み権限（PAT）が要り、
  履歴もコードと一緒に残らない。
- **ワークフローから JSON をコミットして前回値を進める**: main への自動コミットが公開ミラーの
  同期を毎回走らせ、「検証済み」と「見ただけ」の区別も消える。
- **パースエラーの件数そのものにアラームを張る**: 同じ訪問者の再試行で膨らむため、平常時の
  1日7件と v1.0.8 の件（1日6件）を区別できなかった。
- **他タイトルにも `unknown_version` を広げる**: th07 の `0x07`・th10 以降のヘッダの `u32`・
  th13/14 の版バイトは、どの値がありうるかを網羅できておらず、表にすると既存の正しいリプレイを
  弾く恐れがある。Steam で更新が来る th06c・th06nc は版番号で配置が決まる T6RP なので、ここだけで
  効果がある。他タイトルの形式変更は `corrupt` として訪問者数のアラームで拾う。
- **公開ミラーからワークフローを除く**: `if: github.repository == 'hakatashi/sattori-dev'` で
  ミラー側では動かないため、除外の仕組みを増やすほどではない。

## 影響範囲

- th06 系の版番号表 `VARIANTS_BY_VERSION`（`packages/replay-parser/src/games/th06.ts`）。新しい版に
  対応するときはここへ足す。足し忘れると `unknown_version` のまま。
- `scripts/steam-build-watch/known-builds.json`。更新を検証したら buildid を書き換える
  （`.claude/skills/verify-game-update/SKILL.md`）。Steam 配信のタイトルを足すときはここに1件足す。
- `POST /beacon` の `parse_error` の契約（`packages/shared/src/analytics.ts`）。`magic` は replay-parser が
  既知と判定したものしか送らない（任意ファイルの先頭バイトを集めないため、
  [`0024`](0024-cookieless-analytics-beacon.md)）。
- `POST /beacon` は認証が無いので、`unknown_version` を偽装したビーコンでもアラームは鳴る。
  通知だけで自動の処置は無いため許容している。
