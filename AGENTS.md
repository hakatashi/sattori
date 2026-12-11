# AGENTS.md

Sattori（東方リプレイ録画ウェブサービス）の全体設計。着手前に必読。**ここには常に踏まえて
おくべき情報だけを置き、詳細は各パッケージの README と `docs/` に分割してある**（§4・§6）。
**毎セッション常時ロードされる**ため、追記型の情報（既知の制約・検証結果・根拠）を書き足しては
ならない。上限は200行 / 16 KB（詰め込んでよい容量ではない。`docs/documentation-guidelines.md` §6）。

## 1. サービス概要と現状

東方Projectのリプレイファイル（`.rpy`）をアップロードすると AWS 上で自動録画し、動画を
ダウンロードできる無料サービス。動画に詳しくないファンでも迷わず使えることを最優先とし、UI は
説明を最小限に、操作を単純にする。想定利用規模は**月間最大1000回**の録画で、コストとオペレー
ションの最小化を最優先に設計判断を行っている。主要機能は実装済みで、2026-08-22に初回リリース済み。
対応タイトルは th06・th06c・th06nc・th07・th08・th09・th10・th11・th12・th13・th14・th15・th16・th20・th128 の15本。未実装・未検証の事項は
[`docs/known-limitations.md`](docs/known-limitations.md) に一覧してある。実機検証レポート群は
[`research/touhou-recorder/`](research/touhou-recorder/README.md)（旧PoC リポジトリのスナップショット、不変）にあり、
各所の「touhou-recorder reports/NN」は同 `reports/NN_*.md`。

## 2. アーキテクチャ概観

**リージョンは `eu-south-2`（スペイン）**。**SESとCloudFront用ACM証明書だけ`us-east-1`に
残している**（`SattoriEdgeStack`、[`0001`](docs/decisions/0001-region-eu-south-2-ses-us-east-1.md)）。**GPUワーカーだけは
eu-south-2のSpot枯渇時に`eu-north-1`で起動する**（`AWS_REGION`はeu-south-2のまま。EC2のAPIは
リージョンを明示して呼ぶこと。[`0061`](docs/decisions/0061-gpu-capacity-fallback-to-eu-north-1.md)・[`0062`](docs/decisions/0062-gpu-fallback-region-local-output-and-title-assets.md)）。

```
[ブラウザ: React/Vite SPA]
  ① 署名付きURLで .rpy を S3 へ直接PUT（解析・プレビューはブラウザ内で並行実行）
  ② POST /magic-links でメール認証（status: pending のジョブ作成）
  ③ メール内リンクから POST /jobs/{jobId}/start で録画ジョブ起動
  ④ GET /jobs/{id} をポーリングして進捗表示・DL
        ▼
[API Gateway HTTP API] → [Lambda ハンドラ群] → [DynamoDB: ジョブ状態・レート制限]
        ▼ startJob が Step Functions を StartExecution
[Step Functions(Standard, 1ジョブ=1実行)] ワーカーを1台**割り当て**、ワーカー自身が taskToken
   で成否を通知。失敗時は孤児をterminateしつつ最大10回リトライ(`apps/api/src/retryPolicy.ts`。Spot在庫の枯渇を除く、§3)
        ├─(A) 自宅サーバーが空いていればオファーを書いて数十秒待つ。常駐デーモン
        │      (`home-worker/`)がclaimすれば同じイメージをローカル実行(§3)
        ▼(B) claimされなければオファーを撤回しEC2へ
[EC2 Fleet ワーカー(Spot, Docker: Wine+Xvfb+ffmpeg+Python)]
   .rpy取得 → 録画 → 生動画をS3へチェックポイントUP → 配信用変換(1パス)
   → S3へUP → DynamoDB更新 → taskToken通知 → 停止
        ▼
[S3(出力) → CloudFront(OAC)] → ブラウザからDL
        ▼ status="done" への更新を DynamoDB Streams が拾って
[Lambda: sendCompletionEmail] → SES(us-east-1) で完了メール送信
```

これとは別に、**EventBridgeの定期実行（10分間隔）で孤児EC2を掃除する Lambda**（Issue #23）が走る。
**AWS上に実在するインスタンス（タグ`sattori:jobId`）を起点に走査する**
（[`0017`](docs/decisions/0017-orphan-sweep-from-aws-instances.md)）。

## 3. 常に踏まえておくべき設計判断

どのパッケージで作業する場合も影響する、確定済みの全体方針。**知らずに作業すると誤った
変更をしてしまうもの**だけを置く。**根拠と採らなかった選択肢は
[`docs/decisions/`](docs/decisions/README.md) にある —— 変える前に必ず該当の1件を開くこと。**

- **ウェブ基盤は AWS フルサーバーレスに統一**。録画基盤が AWS 固定で、他クラウドを混ぜると
  クロスクラウドの IAM 連携が増えるため。唯一の例外が SES（§2）。
- **IaC は AWS CDK（TypeScript）だが、EC2 の起動だけは実行時に AWS SDK で行う**。
  **新しいインフラを足す際もこの分離を崩さないこと**
  （[`decisions/0002`](docs/decisions/0002-ec2-launch-at-runtime-not-iac.md)）。
- **録画ジョブは Step Functions（Standard）でオーケストレーションする**（1ジョブ=1実行）。
  **進捗はポーリング**（[`decisions/0006`](docs/decisions/0006-progress-polling-not-websocket.md)）。
- **配信は必ず CloudFront 経由**（S3 直リンク禁止）。永年無料枠で egress を実質ゼロにできる。
- **録画ワーカーは EC2 Fleet と自宅サーバーの2種類あり、どちらも同じ ECR イメージ・同じ taskToken
  契約で動く**（Issue #49。自宅へは段に自宅ワーカーがあるときだけ来る。GPUの段は別ECRイメージを使う、
  [`0046`](docs/decisions/0046-gpu-ec2-instance-and-fixed-ami.md)〜[`0048`](docs/decisions/0048-separate-ecr-repo-for-gpu-workers.md)）。自宅マシンは NAT 配下で
  到達できないため割り当ては**Pull 型**（[`0018`](docs/decisions/0018-home-worker-pull-assignment.md)）。**ワーカーの中に「自宅かEC2か」
  の分岐を作らないこと** —— 環境差分は起動側が渡す環境変数（`apps/api/src/workerEnv.ts`）で表す。
- **録画速度・インスタンスタイプ・リージョンは、タイトルごとの「録画の段」の配列が決める**
  （`packages/shared/src/recordingPlan.ts`。ユーザーは速度を選ばない）。段を先頭から試し、使い切った段は
  `capacityExhaustedTargets`へ記録して飛ばす——**ジョブの速度は途中で変わりうる**。**フォールバックを変える
  ときは配列だけを書き換え、起動側に段やタイトルの分岐を書かないこと**（[`0066`](docs/decisions/0066-recording-fallback-plan-as-config.md)）。
  ワーカーへは `FPS_LIMIT_TARGET_HZ` と `GPU_WORKER=1` を渡すだけで、**ワーカー側に倍率やタイトルの
  分岐を作らない**（[`0010`](docs/decisions/0010-slow-motion-no-worker-side-branching.md)・[`0058`](docs/decisions/0058-speedup-recording-on-gpu-instances.md)）。
- **Spot在庫の枯渇はジョブの中で永続エラーとして扱う**。その段は同じ`Launch`の中で飛ばし、リトライでも試さない。全段が尽きたら直ちに失敗させる（[`0063`](docs/decisions/0063-spot-capacity-shortage-is-permanent-within-a-job.md)）。
- **録画ワーカー（`worker/`）だけ Python**。**この例外は録画パイプラインに限る**（自宅ワーカーの
  常駐デーモン`home-worker/`は TypeScript、[`decisions/0003`](docs/decisions/0003-worker-python-home-worker-typescript.md)）。
- **jobId 自体が認可の秘密値**（メール認証と濫用対策を兼ねる。
  [`decisions/0004`](docs/decisions/0004-job-id-as-authorization-secret.md)）。
  **管理画面（`/admin`）の認証は別系統**で、SSM の共有トークンを Lambda Authorizer が検証する
  （[`decisions/0005`](docs/decisions/0005-admin-auth-ssm-shared-token.md)）。
- **録画パイプラインの変更と、新しい作品タイトルの追加は、クラウドでの実機検証を必ず経ること**
  （裏付けは [`docs/reports/`](docs/reports/README.md) に残す）。ただし**フレーム同期の段
  （`captureMode: "frameSync"`）のインスタンスタイプは、品質に影響せず速度だけが変わるので、綿密な実機検証を
  しない**（足すときは必要なら簡単な速度検証だけ。`.2xlarge`帯の`c7i`/`c7a`/`m7i`と`c7i.4xlarge`は運用実績があり
  検証不要。[`decisions/0078`](docs/decisions/0078-frame-sync-plan-and-instance-type-verification-policy.md)）。
  **実時間（`realtime`）の段のインスタンスタイプは従来どおり実機検証が要る**: 「同スペック帯・同価格帯だから
  安全」という推測は繰り返し裏切られている（例外は[`0042`](docs/decisions/0042-2xlarge-instance-type-group-precedent.md)）。
- **重複フレーム率の自動チェックは録画開始15〜45秒の30秒スポットしか見ておらず**（Issue #93）、
  背景が常時動くタイトルでは処理落ちを過小評価しうる。**品質評価ではリプレイのframeCountとの
  理論尺比較も必ず併用すること**（`docs/known-limitations.md` §3）。
- **管理画面のコスト表示は推定値であって請求額ではない**（`packages/shared/src/cost.ts`）。
  リージョンや候補インスタンスタイプを変える場合は単価定数も見直すこと（同 §7）。

## 4. モノレポ構成

pnpm workspaces + Turborepo。Node 24 / pnpm 10.33（`.tool-versions` で asdf 管理）。
**各パッケージの詳細は README にある。作業前に必ず該当する README を開くこと。**

| パッケージ（詳細はリンク先） | 役割 |
| --- | --- |
| [`packages/shared`](packages/shared/README.md) | 型定義（ゲーム・リプレイ・ジョブ・API 契約） |
| [`packages/replay-parser`](packages/replay-parser/README.md) | `.rpy` デコーダ。npm 名 `@sattori/touhou-replay-parser`（OSS公開のため `@sattori/shared` 非依存） |
| [`apps/api`](apps/api/README.md) | Lambda ハンドラ・EC2起動・課金/レート制限・管理API |
| [`apps/web`](apps/web/README.md) | フロントエンド SPA（`react-router-dom`、vite） |
| [`worker`](worker/README.md) | 録画パイプライン（Python、docker） |
| [`home-worker`](home-worker/README.md) | 自宅サーバー常駐デーモン（Issue #49） |
| [`infra`](infra/README.md) | AWS CDK スタック |

**TypeScript の約束事**（全 TS パッケージ共通）: `tsconfig.base.json` は `NodeNext` +
`verbatimModuleSyntax` + `strict` + `noUncheckedIndexedAccess`。**相対 import は `.js`
拡張子で書く**（NodeNext 流儀。`apps/web` と `infra` は Bundler 解決なので `.ts`）。
テストファイルは tsc の `build` から除外し、vitest の `include: src/**/*.test.ts` で拾う。

```bash
pnpm build / pnpm test / pnpm typecheck        # turbo で全パッケージ横断
pnpm --filter @sattori/web dev                 # フロント開発サーバ(:5173, /api を :8787 へproxy)
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm --filter @sattori/infra synth   # CDK 合成
```
> 注: CDK の NodejsFunction が**ルートから `esbuild` を exec する**ため、ルートの devDependencies に置いてある。

## 5. ジョブ状態機械（横断的に使われる）

`pending → queued → launching → recording → converting → done | failed`
（`packages/shared/src/job.ts`）。フロント・API・ワーカーの3者が共通で参照するため、状態の意味を
変える場合は3パッケージすべての整合を確認すること（`packages/shared/README.md`）。

## 6. ドキュメント・手順の置き場所

**ドキュメントに何かを書き足す前に
[`docs/documentation-guidelines.md`](docs/documentation-guidelines.md) を読むこと**。
書き換えるファイルには追記せず、追記型の情報は1件1ファイルで増やす:

- **現在の仕様が変わった** → 該当パッケージの `README.md` を**書き換える**（追記しない）
- **なぜそうしたかの根拠・踏んだ地雷** → [`docs/decisions/`](docs/decisions/README.md)（軽量ADR。一覧に1行足す）
- **実機検証・実測をした** → [`docs/reports/`](docs/reports/README.md)（不変。長大な調査は `docs/research/`）
- **既知の制約・未実装事項** → [`docs/known-limitations.md`](docs/known-limitations.md)
- **手順が増えた** → `docs/runbooks/` か Skill
- **技術検証をする・不採用コードを置く** → [`docs/runbooks/experiment-workflow.md`](docs/runbooks/experiment-workflow.md)

移設・分割の際は必ず相互リンクを張ること（同ガイドライン §5.5）。

デプロイ・運用手順は Skill（`.claude/skills/`）にしてある。**Issue・PR を作成する前に必ず
[`docs/runbooks/issue-workflow.md`](docs/runbooks/issue-workflow.md) を読むこと**。**Issue を解決する修正は直接 main にコミットせず必ず PR を
作り、本文に `Closes #xxx` を書くこと。**
