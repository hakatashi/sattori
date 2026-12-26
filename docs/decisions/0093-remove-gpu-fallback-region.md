# 0093. GPUのフォールバック先（eu-north-1）を撤去し、eu-south-2 だけで録画する

- **状態**: 有効（ただし残していた`gpu:eu-south-2`の段は[`0098`](0098-remove-gpu-steps.md)で廃止）
- **決定日**: 2026-12-24
- **対象**: packages/shared / apps/api / apps/web / infra / docs
- **関連**: Issue #472、#296、#313、Epic #399、[`0001`](0001-region-eu-south-2-ses-us-east-1.md)・
  [`0061`](0061-gpu-capacity-fallback-to-eu-north-1.md)・[`0062`](0062-gpu-fallback-region-local-output-and-title-assets.md)（この2件を置き換える）・
  [`0063`](0063-spot-capacity-shortage-is-permanent-within-a-job.md)・[`0078`](0078-frame-sync-plan-and-instance-type-verification-policy.md)

録画ワーカーのEC2は一次リージョン（eu-south-2）でだけ起動する。GPUの段は`gpu:eu-south-2`の1段になり、
枯渇したら次の段は無い。**過去のジョブの記録には`gpu:eu-north-1`・`workerRegion=eu-north-1`が残っている**ので、
それを読む処理（コスト推定・管理画面の表示・terminate）は消さないこと。

## 背景

0061・0062のフォールバックは、GPUの段がジョブの主経路だった時期に、eu-south-2の`g6f.2xlarge`の長期枯渇を
避けるためのものだった。フレーム同期の導入（2026-11-23、Epic #399）でGPUの段は全タイトルの最後の段になり、
使われなくなった（Issue #472、2026-12-18時点のジョブテーブル全890件の集計）:

| 期間 | GPUで動いたジョブ | うち eu-north-1 |
| --- | --- | --- |
| 2026-10 | 96 | 36 |
| 2026-11 | 1（11/6） | 0 |
| 2026-12 | 0 | 0 |

フレーム同期導入以降の168件では、GPUの段を試した記録（`capacityExhaustedTargets`）も無い。一方で、専用スタック・
ECRとS3の複製・AMIのコピー・複製の到着待ちという維持の手間と固定費が残っていた。

## 決定

- **段**: `recordingPlan.ts`の`gpuSteps()`（2段）を`gpuStep()`（`gpu:eu-south-2`の1段）にする。残る段の`id`は変えない。
- **起動**: `launchTierFor()`は一次リージョン以外の段に null を返す（撤去したリージョンを指定した過去の実験ジョブを
  再実行した場合など）。タグでの探索・孤児掃除も一次リージョンだけを見る。
- **配信**: 出力バケットは1つなので、`outputRegion`による配信パスの切り替えとMediaCdnの`/eu-north-1/*`を消す。
- **管理設定**`forceGpuFallbackRegion`を消す。DynamoDBに残った値は無視し、次の更新で消える。
- **インフラ**: `SattoriGpuFallbackStack`、ECR・S3の複製設定、固定名のインスタンスプロファイル、`GPU_FALLBACK_*`を消す。
  実リソースの削除は[`docs/runbooks/remove-gpu-fallback-region.md`](../runbooks/remove-gpu-fallback-region.md)。
- **残すもの**:
  - `JobRecord.workerRegion`・`titleAssetsRegion`・`outputRegion`と、コスト推定の`interRegionTransfer`。2026-10〜11月の
    ジョブの推定額が変わらないようにするため。段の`id`が`gpu:`で始まる記録は、配列に無くてもGPUの単価で推定する。
  - `terminateInstance()`のリージョン引数。
  - ワーカーの環境変数`OUTPUT_BUCKET_REGION`・`TITLE_ASSETS_BUCKET_REGION`・`CHECKPOINT_BUCKET*`。起動側は常に一次
    リージョンの値を渡す。ワーカーイメージの作り直しと録画の再検証を、この撤去に巻き込まないため。

## 根拠

- 使われていないことは上の集計のとおり。CPUのフレーム同期の段が先に2段あるので、GPUの段が枯渇していても録画は成立する。
- 走行中ジョブとの互換: `capacityExhaustedTargets`に`gpu:eu-north-1`が残っていても、配列に無い`id`は判定に影響しない
  （`recordingPlan.test.ts`）。
- 出力バケットの保持期間は7日で、eu-north-1で最後に動いたジョブは11/6以前。2026-12-24に、eu-north-1の出力バケットが
  空であること、EC2インスタンスが無いことを確認した。配信パスを消して切れるリンクは無い。

## 採らなかった選択肢

- **別リージョンへの移行・追加**: 直近7日のSpot平均価格はeu-south-2が最安（ap-northeast-1は約2.7倍、us-east-1は約2.1倍）。
  ダウンロードはCloudFront経由なので、利用者の近くへ移す利点も小さい（Issue #472）。
- **GPUの段もまとめて廃止する**: 将来の方向ではあるが、倍速録画・GPU用ECR・AMI・vCPU台帳（0056）の整理を伴うので別Issueにする。
- **設定だけ外してコードを残す**: 使わない分岐とスタックの保守が続くため。必要になれば0061・0062とgit履歴から戻せる。

## 影響範囲

- 録画の段・Launch: `packages/shared/src/recordingPlan.ts`、`apps/api/src/ec2.ts`（[`ec2-launch.md`](../../apps/api/docs/ec2-launch.md)）
- コスト推定: `packages/shared/src/cost.ts`（[`known-limitations.md`](../known-limitations.md) §7）
- インフラ: `infra/lib/sattori-stack.ts`・`infra/lib/gpu-worker.ts`（[`infra/README.md`](../../infra/README.md)）
- 0063の「枯渇した段はジョブの中で二度と試さない」は引き続き有効。段の例に出てくる`gpu:<eu-north-1>`だけが無くなった。
