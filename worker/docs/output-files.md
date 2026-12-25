# 出力ファイル（`convert.py`・S3キー）

録画後の配信用変換（1パスで何をまとめて行うか）、生データのアップロードとの並列化、
S3キーごとの中身と保持の参照仕様。変換処理・出力キー・DynamoDBの`outputPath*`を触る前に
読むこと。[`worker/README.md`](../README.md) §4 から分けた。

録画完了後に `convert.py` で配信用に変換する(同時録画中の変換は4vCPU構成で重複フレーム率
を悪化させるため採用しない、reports/21)。変換は1回の ffmpeg 呼び出しで、次をまとめて行う:

- **リプレイ再生区間外のカット**(Issue #266): 再生を確定するキーの1秒前(ゲーム内時間)から
  終了検知の連続一致が始まったフレームまでを残す。範囲は録画スクリプトが`--cut-result-path`の
  JSONで渡す(`recording/cut.py`、[`decisions/0059`](../../docs/decisions/0059-cut-range-decided-by-recorder.md))
- 等倍への戻し(倍速録画、[`recording-speed.md`](recording-speed.md))
- 解像度の引き上げ: 高さ720px未満は720pへ、720px超1080px未満は1080pへ(YouTube対策、
  `convert.py`の docstring)。ちょうど720p・1080pの録画はそのまま
- ウォーターマークの合成(動画の冒頭6秒)
- 映像・音声とも0秒始まりに揃える(音声の先頭の遅れは実際の無音で埋める。MP4の空編集にすると
  ブラウザによっては音ズレする、Issue #301)

**アップロードする動画は、どの録画でも配信版と録画の生データの2つ**(Issue #494、
[`decisions/0097`](../../docs/decisions/0097-raw-recording-served-as-is-and-uploaded-in-parallel.md))。
生データは再エンコードもカットもせずに「変換前の動画」として配信する。そのため、メニューの自動操作と
終了検知を確定させるまでの静止画面が入り、実時間の経路では同期マーカーの音も、倍速録画では早送りの
映像・音声もそのまま残る。

生データのアップロードは、録画の完了直後に裏で始めて**変換と並列に進める**(`raw_upload.py`、Issue #263)。

- `status` は録画の完了直後に `converting` へ進む。`outputPath` は生データを置き終えた時点で書く
- 変換が先に終わったら `uploading` で生データの残りを待ち、続けて配信版を上げる。`uploadTotalBytes` は
  「生データの残り + 配信版」
- `done` にするのは両方が揃ってから。変換に失敗したときも、生データを置き終えてから失敗を通知する

| S3キー | 内容 |
| --- | --- |
| `videos/{jobId}.mp4` | 録画の生データ(カット前、DynamoDB `outputPath`)。変換から再開するための
  チェックポイント(`worker/README.md` §6)と、「変換前の動画」としての配信を兼ねる |
| `videos/{jobId}_720p.mp4` | 配信版(DynamoDB `outputPath720p`)。`_720p` は歴史的な接尾辞で、
  実際の解像度は録画によって変わる |
| `progress/{jobId}/{unixMillis}.jpg` | 録画中の進捗スクリーンショット(DynamoDB
  `previewImagePath`)。スナップショット毎にユニークなキーを使う(CloudFrontの長期キャッシュ
  で古い画像が返り続けるのを避けるため) |
| `worker-logs/{jobId}/ffmpeg-upscale.log` | 配信用変換のffmpeg生ログ(キー名は互換のため
  `upscale`のまま)。`convert.py` が `-progress` の生出力をローカルファイルへ書き、
  `entrypoint.py` が `finally` でS3へ上げる。CloudWatchには変換失敗時のみ末尾2000バイトを
  残す(数千行を流すと管理画面のログビューアで他のログが埋もれるため。Issue #58)。
  `OutputBucket`内で3日のライフサイクルルールがあり、DynamoDBには保存しない
  (jobIdから決定的に導出可能、`apps/api/src/downloads.ts`の`buildFfmpegUpscaleLogKey`) |
| `diagnostics/{jobId}/attempt{n}-{classification}.jpg` | 試行を破棄した際の最終フレーム
  (`timeout`/`duplicate_rate`のいずれか、Issue #159)。早期に打ち切られた
  ジョブは`progress/`にスナップショットが1枚も残らず失敗時の画面を事後確認できないため、
  `recording.artifacts.save_diagnostics_snapshot()`が試行ごとに1枚だけ書き出し、
  `entrypoint.py`の`upload_diagnostics_snapshots_if_present()`がまとめてアップロードする。
  `progress/`と違い決定的なキー(ジョブID+試行番号+分類)なのでDynamoDBには保存しない。
  専用のライフサイクルルールは無く既定の`OUTPUT_RETENTION_DAYS`に乗る |

動画のアップロード時には**そのバイト数も DynamoDB へ記録する**
(`outputBytes`/`outputBytes720p`、Issue #60)。管理画面のコスト推定の入力で、動画サイズは
本サービスのコスト構造で最大のレバレッジ(`docs/research/aws-region-cost-analysis.md` §6)
なので平均値で丸めずジョブ単位の実測を残す(生動画のサイズは、チェックポイントから再開した
ジョブがアップロードを通らないため`done`遷移時にも併せて書く)。

> Issue #494 より前に完了したジョブは出力の構成が違う。カット済みの元解像度版
> `videos/{jobId}_raw.mp4` を `outputPath` が指すものと、配信版1本だけで `outputPath` が
> `_720p.mp4` を指し `outputPath720p` が null のものがある。API・フロントは両方を扱える。
