# GPUフォールバック先（eu-north-1）の実リソースを削除する手順

Issue #472（[`decisions/0093`](../decisions/0093-remove-gpu-fallback-region.md)）のデプロイ時に**1回だけ**行う。
コードから`SattoriGpuFallbackStack`を消してもAWS上のスタックは消えないので、手で削除する。

> **2026-12-24に実施済み**。§5の確認まで済み、eu-north-1に残っているのはアカウント既定のVPCだけ
> （`CDKToolkit`とステージング用バケットも削除した）。以下は記録として残す。
> 文中のeu-south-2のGPUの段も、その後廃止した（[`0098`](../decisions/0098-remove-gpu-steps.md)）。

**順序は「本体のデプロイ → フォールバックスタックの削除」**。デプロイ前の本体は、フォールバック側のバケット・
Launch Template・ECRリポジトリを固定名で参照している（配信オリジン・複製先・起動先）。先に消すと、GPUジョブの
起動・タイトル資産の複製・配信が壊れる。

## 1. 事前確認

```bash
source scripts/sattori-env.sh
# インスタンスが無いこと（terminated以外が0件）
aws ec2 describe-instances --region eu-north-1 \
  --filters Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].[InstanceId,State.Name]' --output text
# 出力バケットが空であること（残っていれば7日の保持期間が過ぎるのを待つ。消すとダウンロードできなくなる）
aws s3 ls "s3://sattori-output-${SATTORI_AWS_ACCOUNT_ID}-eu-north-1" --recursive --region eu-north-1
```

2026-12-24の時点では、どちらも0件だった。

## 2. 本体のデプロイ

`deploy-sattori` skillのとおり`pnpm run deploy`する。ワーカーイメージのpushは要らない（ワーカーは変えていない）。
デプロイ後、本体がeu-north-1を参照していないことを確かめる:

```bash
aws ecr describe-registry --region eu-south-2 --query 'replicationConfiguration.rules'   # []
aws s3api get-bucket-replication --region eu-south-2 --bucket "$SATTORI_TITLE_ASSETS_BUCKET"  # ReplicationConfigurationNotFoundError
```

続けて動作を確かめる:

- 通常のジョブを1本流し、完走してダウンロードできること。
- GPUの段（eu-south-2）に到達できること。`POST /admin/experiments`で`platform: "gpu"`・`region: "eu-south-2"`・
  `instanceTypes: ["g6f.2xlarge"]`の実験ジョブを流す（[`experiment-workflow.md`](experiment-workflow.md) §2）。
  **在庫が無ければ`capacity_exhausted`で失敗するのが正しい動作**。それ以外の失敗なら調べる。

ここまでで問題があれば、PRをrevertしてデプロイし直せば元に戻る。§3以降は戻すのに手間がかかるので、確認してから進む。

## 3. フォールバックスタックの削除

CDKのアプリから消えているので`cdk destroy`は使えない。CloudFormationから直接消す。

```bash
aws cloudformation delete-stack --region eu-north-1 --stack-name SattoriGpuFallbackStack
aws cloudformation wait stack-delete-complete --region eu-north-1 --stack-name SattoriGpuFallbackStack
```

VPC・Launch Template・ECRレプリカ（中身ごと）・出力バケット・タイトル資産レプリカ（全バージョンごと）が消える。
タイトル資産の原本はeu-south-2の`TitleAssetsBucket`にあり、影響しない。

## 4. スタックの外にあるもの

GPU AMIのコピーは手で作ったもの（`copy-image`）なので、スタックを消しても残り、スナップショットが課金され続ける。

```bash
# 名前がsattori-worker-gpu-で始まるAMIと、そのスナップショットを確認してから消す
aws ec2 describe-images --region eu-north-1 --owners self --filters 'Name=name,Values=sattori-worker-gpu-*' \
  --query 'Images[].[ImageId,Name,BlockDeviceMappings[].Ebs.SnapshotId]' --output json
aws ec2 deregister-image --region eu-north-1 --image-id <AMI ID>
aws ec2 delete-snapshot --region eu-north-1 --snapshot-id <スナップショットID>
```

**`--region eu-north-1`を必ず付けること**。eu-south-2にある同名のAMIは本番で使っている。

`CDKToolkit`スタック（`cdk bootstrap`で作ったもの）は、このリージョンで他にCDKを使っていなければ消してよい。
ステージング用のバケット`cdk-hnb659fds-assets-<account>-eu-north-1`はスタックを消しても残るので、別途消す。

## 5. 残っていないことの確認

```bash
aws cloudformation list-stacks --region eu-north-1 \
  --query 'StackSummaries[?StackStatus!=`DELETE_COMPLETE`].[StackName,StackStatus]' --output text
aws ec2 describe-snapshots --region eu-north-1 --owner-ids self --query 'Snapshots[].SnapshotId' --output text
aws ecr describe-repositories --region eu-north-1 --query 'repositories[].repositoryName' --output text
aws logs describe-log-groups --region eu-north-1 --log-group-name-prefix /aws/lambda/SattoriGpuFallbackStack \
  --query 'logGroups[].logGroupName' --output text   # CDKのカスタムリソースのログ。残っていれば消す
aws s3 ls | grep eu-north-1
```
