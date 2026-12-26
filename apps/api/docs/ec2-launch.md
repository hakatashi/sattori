# EC2 ワーカーの起動（`ec2.ts` / `sfn/launch.ts`）

EC2 Fleet でワーカーを起動する部分の参照仕様。候補インスタンスタイプ、
起動の段のフォールバック、UserData の中身を扱う。インスタンスタイプ・起動経路・
UserData を変える前に読むこと。[`apps/api/README.md`](../README.md) §4・§7 から分けた。

## 1. EC2 Fleet インスタンスタイプの分散配置（`ec2.ts`, Issue #29）

サブネット（=AZ）×候補インスタンスタイプの全組み合わせを `CreateFleet` の
`Overrides` に渡し、`AllocationStrategy: "price-capacity-optimized"`
（`SingleInstanceType: false`）で配置する。**候補は録画の段ごとに違い、段と候補の一覧は
`packages/shared/src/recordingPlan.ts`の`RECORDING_PLANS`が唯一の出典**（Issue #317、
[`decisions/0066`](../../../docs/decisions/0066-recording-fallback-plan-as-config.md)）。

| 段 | 定数（`recordingPlan.ts`） | 候補インスタンスタイプ |
| --- | --- | --- |
| フレーム同期の`.2xlarge`帯（全タイトル、段の`id`は`cpu-fs-2xl:<region>`） | `FRAME_SYNC_2XLARGE_INSTANCE_TYPES` | `c7i.2xlarge` / `c7a.2xlarge` / `m7i.2xlarge`（運用実績あり。フレーム同期はタイプが品質に影響しないので、足すときの検証は簡単な速度確認だけ、[`decisions/0078`](../../../docs/decisions/0078-frame-sync-plan-and-instance-type-verification-policy.md)） |
| フレーム同期の`.4xlarge`帯（全タイトル、`cpu-fs-4xl:<region>`） | `FRAME_SYNC_4XLARGE_INSTANCE_TYPES` | `c7i.4xlarge` |

> **候補を足す・変える前に
> [`docs/decisions/0016`](../../../docs/decisions/0016-ec2-fleet-instance-type-diversification.md)
> を必ず読むこと**（各候補の実機検証の裏付け・
> 「同スペック帯だから安全」が繰り返し裏切られている経緯）。インスタンスの起動を
> CDK側へ移さない理由は [`0002`](../../../docs/decisions/0002-ec2-launch-at-runtime-not-iac.md)。
> `CreateLaunchTemplateVersion`の`SourceVersion`に`$Default`ではなく`$Latest`を使う
> 理由（CDKでLaunch Templateを変更してもジョブ起動に反映されないバグの修正）は
> [`0051`](../../../docs/decisions/0051-launch-template-source-version-latest-not-default.md)。

**起動手段は録画の段（`recordingPlan.ts`）で、Spot在庫の枯渇ならその場で次へ進む**（Issue #315・#317、
[`docs/decisions/0063`](../../../docs/decisions/0063-spot-capacity-shortage-is-permanent-within-a-job.md)・[`0066`](../../../docs/decisions/0066-recording-fallback-plan-as-config.md)）。
段を試すループは`launch.ts`の`assignWorker()`、段をLaunch Template・サブネット・イメージへ解決するのは`ec2.ts`の
`launchTierFor()`、1段の起動は`launchRecordingInstance()`。Launch Templateは一次リージョンにしか無いので、
それ以外のリージョンの段と、廃止したGPUの段（過去の実験ジョブに残る`platform: "gpu"`）は解決できず飛ばす
（[`0093`](../../../docs/decisions/0093-remove-gpu-fallback-region.md)・[`0098`](../../../docs/decisions/0098-remove-gpu-steps.md)）。
枯渇した段（全サブネット×全候補が枯渇、`isTierCapacityExhausted()`）は`JobRecord.capacityExhaustedTargets`へ
記録し、リトライでは飛ばす。全段が尽きたら`launch.ts`が`capacity_exhausted`で直ちに失敗させる。クォータ超過は
従来どおりリトライ。`FleetLaunchError`のメッセージは`handleFailure.ts`の容量不足判定（部分一致）が使うので
形式を崩さないこと。試行ごとに作るLaunch Templateのバージョンは結果によらず消す。

起動したリージョンは`JobRecord.workerRegion`に記録し、terminateはそのリージョンへ送る（`ec2ClientFor(region)`）。
今は常に一次リージョンだが、撤去したeu-north-1で動いた過去のジョブの記録が残っている。タグでの探索
（`findJobInstances()`・`listTaggedInstances()`）は一次リージョンだけを見る。

`CreateFleet`が実際に確保したインスタンスタイプ・AZは `result.Instances[0]` から
そのまま取得でき、追加の`DescribeInstances`呼び出しは不要。`JobRecord.instanceType`/
`.availabilityZone`として記録する（`jobs.ts`の`updateJobInstance()`）。これは録画品質の
分析・運用調査用の内部データで、ユーザー向けAPI（`GetJobResponse`）には含めない。

コスト推定（Issue #60）用に、**Spot単価だけは`CreateFleet`のレスポンスに含まれない**ため
`fetchSpotPrice()`が`DescribeSpotPriceHistory`を1回だけ引いて
`JobRecord.spotPricePerHour`へ記録し、`sfn/launch.ts`が`markJobLaunched()`で
`JobRecord.launchedAt`（課金起点）を記録する。**単価の取得に失敗しても録画ジョブは
落とさない**（nullへ縮退）、**`launchedAt`は既に値があれば書き換えない**（条件付き更新、
理由は[`0021`](../../../docs/decisions/0021-cost-estimation-side-data-never-fails-the-job.md)）。

## 2. ワーカー起動スクリプト（UserData, `ec2.ts` の `buildUserData()`）

ベースの Launch Template（AMI/IAM/SGはCDK側で固定）に対し、ジョブ固有のUserDataのみを
持つ新しいバージョンを`CreateLaunchTemplateVersion`で作成してから`CreateFleet`する。
UserDataスクリプトがやること:

- `systemctl disable --now ecs`（ECS最適化AMIをプレーンなdockerホストとして使う）
- `trap 'shutdown -h now' EXIT`（どこで失敗しても必ずインスタンスを終了させる）
- ECRログイン → pull → `docker run`（`--log-opt awslogs-stream=${jobId}`）。ECRのログイン先は
  イメージのレジストリから導く
- コンテナ起動前段階で失敗したら`aws stepfunctions send-task-failure`で即時通知

> **この3点はいずれも事故を経て入れた対策で、消すと再発する**。理由は
> [`docs/decisions/0019`](../../../docs/decisions/0019-userdata-ecs-agent-off-and-bootstrap-failure-notification.md)。

`-e KEY=VALUE`として埋め込む環境変数の値（`taskToken`含む）はすべて`shellEscape()`で
単一引用符に括ってからスクリプトへ差し込む（入口検証をすり抜けた値が来ても
コマンドインジェクションへ変換されない多層防御、Issue #127 SEC-1）。
