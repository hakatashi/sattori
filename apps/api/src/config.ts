/**
 * Lambda 実行時の環境変数から設定を読み込む。CDK 側（infra/）でこれらを注入する。
 */
export interface ApiConfig {
  /** アップロードされた .rpy を置く一時バケット。 */
  uploadBucket: string;
  /** 録画済み動画の出力バケット（CloudFront オリジン）。 */
  outputBucket: string;
  /** CloudFront 配信ドメイン（例: dxxxx.cloudfront.net）。 */
  cdnDomain: string;
  /** ジョブ状態を保持する DynamoDB テーブル名。 */
  jobsTable: string;
  /** 録画ワーカーの ECR イメージ URI。 */
  workerImage: string;
  /**
   * GPU描画必須タイトル（th06nc、Issue #241）専用の録画ワーカー ECR イメージ URI。
   * `worker/Dockerfile.gpu` から別リポジトリ（`worker-gpu`）へビルド・pushする
   * （`workerImage`とはライフサイクル・ベースイメージが異なるため分離している、
   * `docs/decisions/0048-separate-ecr-repo-for-gpu-workers.md`）。
   */
  workerGpuImage: string;
  /**
   * 検証用ECRリポジトリのURI（タグなし。Epic #399・Issue #397、`docs/decisions/0075`）。実験ジョブが
   * `workerImageTag`を指定したときだけ`<URI>:<タグ>`を使う。本番のリポジトリ（2イメージしか保持しない）とは
   * 別なので、検証用タグのpushで本番のイメージは消えない。CPU系・GPU系で別リポジトリ。
   */
  workerExperimentalRepo: string;
  workerExperimentalGpuRepo: string;
  /**
   * タイトル固有アセット(ゲーム本体+WINEPREFIX+MOD)を保管するバケット。ワーカーが
   * GAME環境変数に応じて起動時にダウンロード・展開する（`titles/{game}/assets.tar.gz`、
   * Issue #22）。ECRイメージ自体をタイトル数に依存しない共通部分のみにするための分離。
   */
  titleAssetsBucket: string;
  /** ワーカーコンテナのログを送出する CloudWatch Logs ロググループ名。 */
  logGroup: string;
  /** 録画 EC2 の起動パラメータ。 */
  ec2: Ec2LaunchConfig;
  /** アップロード可能な .rpy の最大サイズ（バイト）。 */
  maxReplayBytes: number;
  /** メール送信のレート制限カウンタを保持する DynamoDB テーブル名。 */
  emailRateLimitTable: string;
  /** キルスイッチ・月間コストガード閾値を保持する DynamoDB テーブル名（Issue #14）。 */
  settingsTable: string;
  /**
   * 常駐ワーカー（自宅サーバー、Issue #49）のハートビートを保持する DynamoDB
   * テーブル名。`Launch` がオファーの可否を判断するために読む。
   */
  workersTable: string;
  /** マジックリンクメールの送信元アドレス（SESで検証済みのドメイン配下）。 */
  sesFromAddress: string;
  /**
   * マジックリンク・完了メールの`Reply-To`に載せる問い合わせ先アドレス
   * （Issue #139 UX-5）。`sesFromAddress`は`no-reply@`固定のため、返信先を別途持つ。
   */
  sesReplyToAddress: string;
  /**
   * SES送信時に指定するConfigurationSet名（`SattoriEdgeStack`が作成、Issue #133 OPS-1）。
   * バウンス・苦情・拒否イベントをSNS経由で運用アラートへ流すための紐付けに使う。
   */
  sesConfigurationSetName: string;
  /** マジックリンクURLを組み立てる際のWebフロントエンドのベースURL（末尾スラッシュなし）。 */
  webBaseUrl: string;
  /**
   * 訪問者アナリティクスのイベントを保持するDynamoDBテーブル名（Issue #142）。
   * `admin/getAnalytics.ts`（Issue #149）が集計に使う。`RecordAnalyticsEventFn`
   * (`POST /beacon`)は別途`loadAnalyticsConfig()`経由でこの値を読む（下記）。
   */
  analyticsEventsTable: string;
  /**
   * GPU録画ジョブのvCPU容量リース（Issue #270）を保持するDynamoDBテーブル名。
   * `gpuSlots.ts`が読み書きする。詳細は
   * `docs/decisions/0056-gpu-vcpu-lease-and-queue.md`。
   */
  gpuSlotsTable: string;
}

export interface Ec2LaunchConfig {
  /** 起動先サブネット（複数AZ）。EC2 Fleet の Overrides に列挙し、AZ分散でSpot中断耐性を上げる。 */
  subnetIds: string[];
  /** AWS リージョン。 */
  region: string;
  /**
   * ベースとなる EC2 Launch Template ID。AMI/インスタンスタイプ/IAMロール/SGは
   * CDK側でこのLaunch Templateに設定済み。ジョブ起動時は
   * `CreateLaunchTemplateVersion` でジョブ固有の UserData のみを持つバージョンを
   * 作成し、`CreateFleet` からそのバージョンを参照する。
   */
  launchTemplateId: string;
  /**
   * GPU描画必須タイトル（th06nc、Issue #241）専用の Launch Template ID。
   * CPU系（`launchTemplateId`）はAMIをSSMパラメータで動的解決するが、GPU系は
   * NVIDIA GRIDドライバ・Xorg設定込みで事前に1回手動構築したカスタムAMIを固定参照する
   * （`docs/decisions/0046-gpu-ec2-instance-and-fixed-ami.md`）。
   */
  gpuLaunchTemplateId: string;
}

/**
 * EC2ワーカーを起動するリージョン（＝Lambda自身のリージョン）。`loadConfig()`を使わない
 * Lambda（孤児掃除）からも呼べるよう、環境変数から直接読む。
 */
export function workerRegion(): string {
  return process.env.AWS_REGION ?? "eu-south-2";
}

/**
 * 必須の環境変数を読む。`loadConfig()` の内部専用ではなく `startJob.ts` からも
 * `STATE_MACHINE_ARN` の読み取りに直接使うため export している。
 *
 * `STATE_MACHINE_ARN` を `ApiConfig`（＝全ハンドラ共通の `commonEnv`）に含めない理由:
 * ステートマシンは Launch/HandleFailure Lambda を呼び出す（Lambda ARN に依存）ため、
 * それらの Lambda の環境変数がステートマシンARNを参照すると CloudFormation の
 * 循環依存になる。`STATE_MACHINE_ARN` は StartExecution を呼ぶ startJob.ts だけが
 * 個別の環境変数として受け取る。
 */
export function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`必須の環境変数 ${name} が設定されていません`);
  }
  return value;
}

export function loadConfig(): ApiConfig {
  return {
    uploadBucket: required("UPLOAD_BUCKET"),
    outputBucket: required("OUTPUT_BUCKET"),
    cdnDomain: required("CDN_DOMAIN"),
    jobsTable: required("JOBS_TABLE"),
    workerImage: required("WORKER_IMAGE"),
    workerGpuImage: required("WORKER_GPU_IMAGE"),
    workerExperimentalRepo: required("WORKER_EXPERIMENTAL_REPO"),
    workerExperimentalGpuRepo: required("WORKER_EXPERIMENTAL_GPU_REPO"),
    titleAssetsBucket: required("TITLE_ASSETS_BUCKET"),
    logGroup: required("WORKER_LOG_GROUP"),
    maxReplayBytes: Number(process.env.MAX_REPLAY_BYTES ?? 5 * 1024 * 1024),
    emailRateLimitTable: required("EMAIL_RATE_LIMIT_TABLE"),
    settingsTable: required("SETTINGS_TABLE"),
    workersTable: required("WORKERS_TABLE"),
    sesFromAddress: required("SES_FROM_ADDRESS"),
    sesReplyToAddress: required("SES_REPLY_TO_ADDRESS"),
    sesConfigurationSetName: required("SES_CONFIGURATION_SET"),
    webBaseUrl: required("WEB_BASE_URL"),
    analyticsEventsTable: required("ANALYTICS_EVENTS_TABLE"),
    gpuSlotsTable: required("GPU_SLOTS_TABLE"),
    ec2: {
      subnetIds: required("WORKER_SUBNET_IDS").split(","),
      region: workerRegion(),
      launchTemplateId: required("WORKER_LAUNCH_TEMPLATE_ID"),
      gpuLaunchTemplateId: required("GPU_WORKER_LAUNCH_TEMPLATE_ID"),
    },
  };
}

/**
 * `RecordAnalyticsEventFn`（`POST /beacon`）専用の設定。他のハンドラと違い
 * `commonEnv`を使わない（`apps/api/README.md`「環境変数」参照。管理系Lambdaと
 * 同じ理由で、このハンドラも計測用テーブル・saltの読み書きしか行わないため）。
 */
export interface AnalyticsConfig {
  analyticsEventsTable: string;
  /** ハッシュ化訪問者IDの日次salt（`analyticsSalt.ts`）を保管する`SettingsTable`（Issue #144）。 */
  settingsTable: string;
}

export function loadAnalyticsConfig(): AnalyticsConfig {
  return {
    analyticsEventsTable: required("ANALYTICS_EVENTS_TABLE"),
    settingsTable: required("SETTINGS_TABLE"),
  };
}
