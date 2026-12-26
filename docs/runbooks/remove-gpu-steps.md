# GPUの録画の段を撤去するデプロイの手順

Issue #500（[`decisions/0098`](../decisions/0098-remove-gpu-steps.md)）のデプロイ時に**1回だけ**行う。
**実行中のStep Functionsが0件のときにデプロイし、AMIは動作確認が済んでから手で消す。**

> **2026-12-26に実施済み**。§4のAMI 2世代とスナップショットの削除まで済んだ。以下は記録として残す。

## 1. 実行中のジョブが無いことを確かめる

実行中のジョブは開始時のステートマシンの定義のまま動く。デプロイで消えた`AcquireGpuSlot`・`ReleaseGpuSlot`のLambdaを
リトライや完了時に呼ぶと、実行が失敗し、ジョブが非終端のまま残りうる。

管理画面（`/admin/settings`）で新規受付を止め、次が0件になるまで待つ。

```bash
source scripts/sattori-env.sh
SM=$(aws stepfunctions list-state-machines --region "$SATTORI_REGION" \
  --query "stateMachines[?starts_with(name, 'RecordingStateMachine')].stateMachineArn" --output text)
aws stepfunctions list-executions --region "$SATTORI_REGION" --state-machine-arn "$SM" \
  --status-filter RUNNING --query 'length(executions)'
```

## 2. デプロイ

`deploy-sattori` skillのとおり`pnpm run deploy`する。ワーカーは変えていないので、イメージのpushは要らない。
ECRの`sattori-worker-gpu`・`sattori-worker-experimental-gpu`は、中のイメージごと消える（`emptyOnDelete`）。

終わったら新規受付を再開する。

## 3. 動作確認

- 通常のジョブが、EC2と自宅ワーカーの両方で完走する（EC2は`POST /admin/experiments`でも確かめられる。
  [`experiment-workflow.md`](experiment-workflow.md) §2）。
- 失敗したジョブのリトライが`Launch`へ戻る（Step Functionsの実行履歴で見る）。
- 過去のGPUジョブの詳細・コストの表示が変わっていない。

問題があれば、ここまではPRをrevertしてデプロイし直せる（ECRが空になるので、GPUを使うならイメージのpushも要る）。

## 4. AMIの削除

GPU用のAMIはCDKの管理外で、消すまでスナップショットが課金される。eu-south-2に2世代ある。
**消すと戻せない**ので、§3が済んでから行う。

```bash
# 名前が sattori-worker-gpu- で始まるAMIと、そのスナップショットを確認する
aws ec2 describe-images --region eu-south-2 --owners self --filters 'Name=name,Values=sattori-worker-gpu-*' \
  --query 'Images[].[ImageId,Name,BlockDeviceMappings[].Ebs.SnapshotId]' --output json
# それぞれについて
aws ec2 deregister-image --region eu-south-2 --image-id <AMI ID>
aws ec2 delete-snapshot --region eu-south-2 --snapshot-id <スナップショットID>
```
