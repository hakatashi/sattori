# 0098. GPUの録画の段を廃止し、CPUのフレーム同期だけで録画する

- **状態**: 有効
- **決定日**: 2026-12-26
- **対象**: packages/shared / apps/api / apps/web / infra / docs
- **関連**: Issue #500（親 #499、後続 #501・#502）、Epic #399、[`0093`](0093-remove-gpu-fallback-region.md)。
  置き換える決定: [`0046`](0046-gpu-ec2-instance-and-fixed-ami.md)・[`0048`](0048-separate-ecr-repo-for-gpu-workers.md)・
  [`0052`](0052-gpu-xorg-driver-file-level-mount-not-directory.md)・[`0053`](0053-mount-32bit-nvidia-client-libraries-for-wine.md)・
  [`0056`](0056-gpu-vcpu-lease-and-queue.md)・[`0057`](0057-revert-eu-south-2a-gpu-exclusion.md)・
  [`0058`](0058-speedup-recording-on-gpu-instances.md)

全タイトルの最後にあったGPU（`g6f.2xlarge`、実時間の倍速・等倍）の段を消し、自宅→EC2のCPU2段（いずれもフレーム同期）
だけにする。**過去のジョブの記録には`gpu:eu-south-2`・`gpu:eu-north-1`が残り、コスト推定が読むので、`gpu:`で始まる
段の`id`を別の意味で使い回さないこと。**

## 背景

フレーム同期の導入（2026-11-23、Epic #399）で、GPUの段は「CPUの段をすべて使い切ったときの最後の受け皿」になった。
2026-12-26にジョブテーブル全947件を集計すると、導入以降の通常ジョブ178件で、GPUの段に到達したものも、いずれかの段を
使い切ったものも0件だった。GPUで最後に動いたジョブは11/6で、その後にGPUを指定した実験ジョブ3件はすべて在庫切れで
起動できなかった。つまり**受け皿としても使えない状態が続き、今も録画できるかを確かめられない**。

一方で、カスタムAMI、専用のECRとDockerfile、vCPUリースの台帳と待ち行列、ステートマシンの枠取りのループ、倍速の経路を
保守し続けており、ワーカーを変えるたびに検証できないGPU側の確認が残っていた（#497など）。

## 決定

- **段**: `recordingPlan.ts`からGPUの段を消す。残る段の`id`・順序・速度は変えない。
- **起動**: `Launch`から始め、リトライも`Launch`へ戻す。vCPUリース・待ち行列・そのリコンサイラ、GPU用のUserData、
  環境変数`GPU_WORKER`、管理設定`skipGpuSteps`（DynamoDBに残った値は無視する）を消す。
- **実験ジョブ**: `platform: "gpu"`は400で弾く。過去のGPU実験ジョブを再実行しても、`launchTierFor()`が null を返すので
  起動せず、`capacity_exhausted`で失敗する。
- **インフラ**: `GpuSlotsTable`、GSI`GpuQueueIndex`、GPU用Launch Template、ECR`sattori-worker-gpu`・
  `sattori-worker-experimental-gpu`、`gpuWorkerAmiIds`を消す。手順は
  [`docs/runbooks/remove-gpu-steps.md`](../runbooks/remove-gpu-steps.md)。
- **残すもの**（過去のジョブの表示とコスト推定のため）:
  - `cost.ts`の`gpu`・`gpuFull`の単価と、`gpu:`で始まる段の判定、`interRegionTransfer`。
  - `JobRecord`の`gpuQueue*`・`speedupFallbackReason`・`options.recordingSpeed`、段の型の`platform: "gpu"`。
  - エラーコード`gpu_queue_timeout`の文言。
  - `GetJobResponse.queuePosition`は`null`を返し続ける。開いたままの古いフロントが`!== null`で判定しており、フィールドが
    無いと全ジョブに待ち行列を表示するため。#501で消す。
- **実時間録画のコードも消す**。ワーカー（#501）とMOD（#502）は別PRに分ける。その間、ワーカーの`GPU_WORKER`・倍速の経路は
  使われないまま残る。

## 根拠

- 一度も使われていない受け皿なので、消しても録画できるジョブは減らない。
- 可用性を補いたくなったら、CPUのインスタンスタイプを足すほうがよい。フレーム同期ではタイプが品質に影響せず、綿密な
  実機検証が要らない（[`0078`](0078-frame-sync-plan-and-instance-type-verification-policy.md)）。

## 採らなかった選択肢

- **段だけ外し、仕組みは残す**: 使わない台帳・AMI・ECRの保守と、検証できない分岐が残る。必要になればgitの履歴から戻せる。
- **実時間録画をCPUの受け皿として残す**: 落ちフレームが出るので既に廃止している（[`0083`](0083-remove-cpu-slow-motion-code.md)）。
- **ワーカー・MODの撤去も1つのPRにする**: 起動側だけでGPUは使われなくなる。ワーカーの変更は録画の再検証を伴うので分ける。

## 影響範囲

一部だけが無効になる決定（それ以外の部分は有効）:

| 決定 | 無効になる部分 |
| --- | --- |
| [`0063`](0063-spot-capacity-shortage-is-permanent-within-a-job.md) | 段の例に出てくるGPUの段だけ。枯渇した段を二度と試さない規則は有効 |
| [`0066`](0066-recording-fallback-plan-as-config.md) | GPUの段、待ち30分・クォータ超過3回目で段を飛ばす契機、`skipGpuSteps` |
| [`0073`](0073-gpu-lease-for-next-ec2-step-and-capture-mode.md) | GPUリースの判定。`captureMode`と推定尺の上限は有効 |
| [`0075`](0075-experiment-jobs-and-experimental-ecr.md) | GPU用の検証用ECRと`platform: "gpu"` |
| [`0078`](0078-frame-sync-plan-and-instance-type-verification-policy.md)・[`0080`](0080-frame-sync-plan-for-640x480-titles.md)・[`0081`](0081-frame-sync-plan-for-th20-and-th06nc.md) | 計画の最後のGPUの段 |
| [`0093`](0093-remove-gpu-fallback-region.md) | 残していた`gpu:eu-south-2`の1段。過去のジョブを読む処理を残す方針は有効 |

- 起動: `apps/api/src/handlers/sfn/launch.ts`・`ec2.ts`（[`ec2-launch.md`](../../apps/api/docs/ec2-launch.md)）
- インフラ: `infra/lib/sattori-stack.ts`（[`infra/README.md`](../../infra/README.md)）
