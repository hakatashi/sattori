import { currentRecordingStep, recordingPlanOf } from "./recordingPlan.js";
import type { JobRecord } from "./job.js";
import { OUTPUT_RETENTION_DAYS } from "./job.js";

/**
 * 録画ジョブ1件あたりのコスト推定（Issue #60）。管理画面のジョブ詳細と
 * コスト集計ページ（`GET /admin/costs`）の両方がこのモジュールを共有する
 * （フロント側で表示だけ再計算して数字が食い違う、という事故を避けるため）。
 *
 * **これは請求額ではなく推定値**である。AWSの実際の請求はアカウント単位・
 * 時間按分・無料枠適用後の金額で確定するため、ジョブ単位に分解した時点で
 * 必ず誤差が乗る。用途は「どのジョブが異常に高いか」「月次でいくら使っているか」
 * を運用者が把握することであり、会計用途ではない。
 *
 * 単価と稼働前提の出典は `docs/research/aws-region-cost-analysis.md`（2026-07-27時点、
 * us-east-1）。2026-08のeu-south-2移設に伴い、単価定数はeu-south-2の値へ入れ替えた
 * （AWS Price List APIおよびSpot価格履歴で2026-08-03に再確認）。リージョンを
 * 再度移す場合はここの定数も入れ替えること。
 */

/**
 * 単価の対象リージョン。表示に添えて「どこの単価か」を明示するために持つ。
 *
 * 2026-10〜11月のGPUジョブには、撤去済みのフォールバック先`eu-north-1`で動いたものがある
 * （Issue #296・#472、`docs/decisions/0093`）が、単価定数はこのリージョンのものだけを持つ。EC2 Spotは
 * 起動したリージョンで実測した単価（`spotPricePerHour`）を記録するので影響せず、
 * EBS gp3（eu-north-1は$0.0836で約5%安い）・パブリックIPv4（全リージョン一律）の
 * 差はジョブ単価に対して無視できるため。代わりに、このリージョン以外で動いたジョブには
 * リージョン間データ転送料（`interRegionTransfer`）を計上する（過去のジョブの表示・集計のために
 * 残してある。今のジョブは常に0）。
 */
export const COST_PRICING_REGION = "eu-south-2";

/** 単価表の調査時点（`docs/research/aws-region-cost-analysis.md`）。 */
export const COST_PRICING_AS_OF = "2026-08-03";

/**
 * ストレージ課金の1GBのバイト数。AWSのストレージ系（S3・EBS）の "GB" は
 * 2^30 バイト（＝GiB）を指すため、10^9 ではなくこちらを使う。
 */
export const BYTES_PER_GB = 1024 ** 3;

/**
 * 月額単価を時間按分するときの「1ヶ月」の時間数。AWSがEBS等の按分に使う
 * 慣用値（730時間 = 365日 / 12ヶ月 × 24時間）。
 */
export const HOURS_PER_MONTH = 730;

/** S3 Standard のストレージ単価（USD/GB-月、eu-south-2、〜450TB帯）。us-east-1と同額。 */
export const S3_STANDARD_USD_PER_GB_MONTH = 0.023;

/** EBS gp3 のストレージ単価（USD/GB-月、eu-south-2）。us-east-1の0.08より僅かに高い。 */
export const EBS_GP3_USD_PER_GB_MONTH = 0.088;

/**
 * ワーカーのルートEBSボリュームサイズ（GiB）。ECS最適化AL2023 AMIの既定値で、
 * Launch Template（`infra/lib/sattori-stack.ts`）でも上書きしていない。
 */
export const WORKER_ROOT_VOLUME_GIB = 30;

/** パブリックIPv4アドレスの単価（USD/時）。全リージョン一律。 */
export const PUBLIC_IPV4_USD_PER_HOUR = 0.005;

/**
 * Lambda・Step Functions・DynamoDB・SES・CloudWatch Logs をまとめた
 * 1ジョブあたりの概算（USD）。個別に計上しても合計で月$2程度（月1000録画）に
 * しかならず、ジョブ単位に正確に分解する労力に見合わないため定数で置く
 * （`docs/research/aws-region-cost-analysis.md` §4.2・§5）。
 */
export const MISC_USD_PER_JOB = 2.0 / 1000;

/**
 * リージョン間データ転送の単価（USD/GB）。`eu-south-2`⇄`eu-north-1`の両方向とも
 * $0.02/GB（送信元リージョン側で課金される。AWS Price List API〔AWSDataTransfer〕で
 * 2026-10-11に両方向とも確認、Issue #296）。データ面（S3・DynamoDB・ログ）はすべて`COST_PRICING_REGION`に
 * あるため、それ以外のリージョンで動いたワーカーの読み書きがこの単価で課金される。
 */
export const INTER_REGION_TRANSFER_USD_PER_GB = 0.02;

/**
 * `titleAssetsBytes`が記録されていないジョブ（このフィールドの追加より前のジョブ、
 * またはワーカーが記録する前に失敗したジョブ）に使うタイトル資産サイズのフォールバック
 * （バイト）。2026-10-11時点のTitleAssetsBucketの12タイトルの中央値（約650MiB、
 * 最小th128の396MiB〜最大th06ncの1.3GiB）。タイトルごとに持たないのは、資産の
 * 差し替え（`upload-title-assets` skill）のたびに定数が古びるのを避けるため——
 * 実測値はワーカーが記録するので、これは旧ジョブ・記録漏れ専用の概算でよい。
 */
export const FALLBACK_TITLE_ASSETS_BYTES = 650 * 1024 ** 2;

/**
 * CloudFront の常時無料枠（GB/月）。12ヶ月限定ではなく Always Free。
 * 現状の月1000録画規模ではこの枠にほぼ収まっている（＝配信コストは$0）が、
 * 720p版の平均サイズが約1GiBあるため**枠を使い切る寸前**という認識が重要
 * （`docs/research/aws-region-cost-analysis.md` §6）。集計APIはこの枠を超えた分だけを
 * 課金対象として計上する。
 */
export const CLOUDFRONT_FREE_TIER_GB_PER_MONTH = 1000;

/**
 * CloudFront の無料枠超過分の単価（USD/GB）。北米・欧州エッジの単価を採用する。
 * 実際の課金は視聴者の地理で決まり、日本のエッジなら $0.114/GB とこれより
 * 34%高い（＝ここでの推定は日本のユーザーが多いほど過小になる）。
 */
export const CLOUDFRONT_USD_PER_GB = 0.085;

/**
 * `spotPricePerHour` が記録されていないジョブ（このフィールドの追加より前に
 * 実行された旧ジョブ、または`DescribeSpotPriceHistory`が失敗したジョブ）に使う
 * フォールバック単価（USD/時、eu-south-2）。
 *
 * インスタンスタイプ個別ではなくサイズ帯（`.xlarge` / `.2xlarge` / `.4xlarge`）で持つ:
 * 候補タイプは`price-capacity-optimized`で選ばれるためどれが確保されるか事前に
 * 決まらず、同帯なら価格差も小さいので、帯の代表値で十分という判断。
 *
 * **`apps/api/src/ec2.ts`の候補インスタンスタイプに新しいサイズ帯を足したら、必ず
 * ここにも足すこと**（AGENTS.md §6）。帯が抜けていると`sizeClassOf()`が既定の
 * `xlarge`へ落ち、th20（`.4xlarge`）なら実額の約1/4で計上される——推定コストは
 * 月間コストガード（`costGuard.ts`）の入力でもあるため、キルスイッチが効かないまま
 * 予算を数倍超過しうる。
 *
 * 暫定値: 2026-08-03時点の直近3日間のSpot価格履歴の単純平均から算出（`c7i`/`c7a`/
 * `c7i-flex`の3タイプ平均）。この後`apps/api/src/ec2.ts`の候補に追加した`m7i`系も、
 * touhou-recorder reports/43の実測（$0.043〜0.104/時間の範囲）を見る限り同じ帯に
 * 収まっており、この定数を大きく動かす必要はないと判断した。`.4xlarge`帯は
 * 2026-08-12時点の`c7i.4xlarge`直近3日間の履歴（42点、$0.110〜0.123）の単純平均
 * $0.1178 を採る——th20のEC2候補はこの1タイプのみ（`ec2.ts`）なので帯の代表値も
 * 実タイプの値そのものでよい。ただしus-east-1時代
 * （`docs/research/aws-region-cost-analysis.md` §2）と同様の30日間・時間重み付き平均（TWA）
 * での再計測がまだのため、実際の値とは数%ずれうる。次にこの定数を見直す際は
 * TWAで再計測すること。
 *
 * `gpu`はGPU必須のジョブ（`requiresGpuRecording()`: th06nc・th15と倍速録画、Issue #241・#288）
 * が使うGPU系インスタンス（`g6f.2xlarge`）の帯。CPU系とは全く別のハードウェア（NVIDIA L4
 * スライス搭載）で価格体系も異なるため、同じ`xlarge`/`2xlarge`に混ぜると誤差が大きい
 * （`sizeClassOf()`は末尾一致だけでは`g6f.2xlarge`と`c7i.2xlarge`を区別できないため、
 * 専用の帯として分離する必要がある）。2026-08-30〜09-29の本番で記録された`g6f.2xlarge`の
 * Spot単価（$0.061〜0.117/時、中央値付近$0.075）と、2026-09-16〜30のSpot価格履歴
 * （eu-south-2a平均$0.075、2b平均$0.088。2cは$0.24前後と突出して高く
 * `price-capacity-optimized`では選ばれにくい）から$0.08を暫定値とする。
 *
 * `gpuFull`はth06ncのかつての最後の段の`g6.2xlarge`（L4フル、Issue #316。0067でCPUの段に置き換えたが旧レコードの推定に使う）。2026-11-04の実測で
 * eu-south-2の各AZが$0.37〜0.45/時と`g6f`の数倍なので分ける（touhou-recorder reports/92）。
 */
export const FALLBACK_SPOT_PRICE_USD_PER_HOUR = {
  xlarge: 0.045,
  "2xlarge": 0.092,
  "4xlarge": 0.118,
  gpu: 0.08,
  gpuFull: 0.4,
} as const;

/**
 * `launchedAt` が記録されていないジョブ（このフィールドの追加より前に実行された
 * 旧ジョブ）に使う、課金対象時間のフォールバック（時間）。本番実績の
 * フルラン中心値0.60時間 × リトライ/Spot中断の割増1.10
 * （`docs/research/aws-region-cost-analysis.md` §1.3）。
 */
export const FALLBACK_BILLED_HOURS = 0.6 * 1.1;

/**
 * 円換算に使う為替レート（JPY/USD）。管理画面の通貨切り替え用。
 *
 * AWSの請求はUSD建てで、実際の請求額は「AWSがその月に適用したレート」で円に
 * 換算される（さらにカード会社の手数料が乗る）ため、ここで固定レートを使う
 * 時点で数%の誤差は避けられない。コスト推定そのものが桁を掴むための概算である
 * 以上、日次でレートを取得する仕組み（外部API・Lambda・キャッシュ）を足す価値は
 * 無いと判断して**定数で持つ**。ズレが気になったらこの値を書き換えるだけでよい。
 */
export const USD_TO_JPY_RATE = 157;

/** `USD_TO_JPY_RATE` を最後に確認した日付。UIに添えて鮮度を明示する。 */
export const USD_TO_JPY_RATE_AS_OF = "2026-08-03";

/** USDを円に換算する（`USD_TO_JPY_RATE`による概算）。 */
export function usdToJpy(usd: number): number {
  return usd * USD_TO_JPY_RATE;
}

/**
 * コスト推定に必要な `JobRecord` のフィールドだけを抜き出した入力型。
 *
 * `capacityExhaustedTargets`・`recordingStepId`は、インスタンスタイプ未記録のジョブのサイズ帯推定
 * （`sizeClassOfJob()`）にだけ使う。
 */
export type JobCostInput = Pick<
  JobRecord,
  | "status"
  | "game"
  | "capacityExhaustedTargets"
  | "recordingStepId"
  | "experiment"
  | "workerKind"
  | "createdAt"
  | "updatedAt"
  | "launchedAt"
  | "doneAt"
  | "instanceId"
  | "instanceType"
  | "spotPricePerHour"
  | "outputPath"
  | "outputPath720p"
  | "outputBytes"
  | "outputBytes720p"
  | "workerRegion"
  | "titleAssetsBytes"
  | "rawCheckpointBytes"
  | "titleAssetsRegion"
  | "outputRegion"
>;

/** コストの内訳（USD）。加算できるよう、集計側でも同じ形を使う。 */
export interface CostBreakdown {
  /** EC2 Spot インスタンス。全体の7割超を占める支配的な項目。 */
  ec2Spot: number;
  /** ルートEBSボリューム（gp3 30GiB）の時間按分。 */
  ebs: number;
  /** パブリックIPv4アドレスの時間課金。 */
  publicIpv4: number;
  /** 出力動画のS3保管料（ライフサイクルルールの保持期間ぶん）。 */
  s3Storage: number;
  /** Lambda/Step Functions/DynamoDB/SES/CloudWatch Logs の概算。 */
  misc: number;
  /**
   * リージョン間データ転送料（Issue #296）。`COST_PRICING_REGION`以外のリージョンで
   * 起動したワーカー（GPUの容量不足フォールバック）だけが計上する。
   */
  interRegionTransfer: number;
}

/** 空の内訳（集計の初期値）。 */
export function emptyCostBreakdown(): CostBreakdown {
  return { ec2Spot: 0, ebs: 0, publicIpv4: 0, s3Storage: 0, misc: 0, interRegionTransfer: 0 };
}

/** 内訳を足し合わせる（集計用。`total`は`sumCostBreakdown`で別途求める）。 */
export function addCostBreakdown(a: CostBreakdown, b: CostBreakdown): CostBreakdown {
  return {
    ec2Spot: a.ec2Spot + b.ec2Spot,
    ebs: a.ebs + b.ebs,
    publicIpv4: a.publicIpv4 + b.publicIpv4,
    s3Storage: a.s3Storage + b.s3Storage,
    misc: a.misc + b.misc,
    interRegionTransfer: a.interRegionTransfer + b.interRegionTransfer,
  };
}

/** 内訳の合計（USD）。 */
export function sumCostBreakdown(breakdown: CostBreakdown): number {
  return (
    breakdown.ec2Spot +
    breakdown.ebs +
    breakdown.publicIpv4 +
    breakdown.s3Storage +
    breakdown.misc +
    breakdown.interRegionTransfer
  );
}

/** 課金対象時間をどう決めたか。UIで推定の確からしさを注記するために返す。 */
export type BilledDurationSource =
  /** `launchedAt` と終了時刻の実測（最も確か）。 */
  | "measured"
  /** まだ実行中で、終了時刻に「現在時刻」を使っている（値は増え続ける）。 */
  | "running"
  /** `launchedAt` が無い旧ジョブ。`FALLBACK_BILLED_HOURS` で代用している。 */
  | "assumed"
  /** EC2が一度も起動していない（pendingのまま期限切れ等）。EC2系のコストは0。 */
  | "not-launched"
  /**
   * 自宅ワーカーが実行した（Issue #49）。EC2/EBS/IPv4の課金は発生しないため0。
   * 自宅サーバーの電気代・回線費用はAWSの請求に現れず、按分する意味も無いので
   * このモジュールでは一切計上しない（「AWSにいくら払っているか」を推定する
   * モジュールであることを崩さないため）。
   */
  | "home-worker";

/** Spot単価をどう決めたか。 */
export type SpotPriceSource =
  /** 起動時に`DescribeSpotPriceHistory`で記録した実測値。 */
  | "recorded"
  /** `instanceType`のサイズ帯から引いたフォールバック単価。 */
  | "fallback-instance-type"
  /** インスタンスタイプ不明。ゲーム（th11か否か）からサイズ帯を推定した。 */
  | "fallback-game";

/** 1ジョブぶんのコスト推定結果。 */
export interface JobCostEstimate {
  breakdown: CostBreakdown;
  /** `breakdown`の合計（USD）。CloudFrontの配信料は**含まない**（後述）。 */
  totalUsd: number;
  /** 課金対象と見なしたEC2稼働時間（秒）。 */
  billedSeconds: number;
  billedDurationSource: BilledDurationSource;
  /** 計算に使ったSpot単価（USD/時）。 */
  spotPricePerHour: number;
  spotPriceSource: SpotPriceSource;
  /**
   * このジョブが生む CloudFront 配信量の見積り（バイト）。「720p版が1回
   * ダウンロードされる」という前提（`docs/research/aws-region-cost-analysis.md` §6 と同じ
   * モデル。ユーザーの大半は720p版だけを落とすと仮定）で、720p版が無ければ
   * 元解像度版で代用する。
   *
   * 配信料そのものを`breakdown`に入れないのは、無料枠(1TB/月)が**アカウント
   * 単位・月単位**で効くためジョブ単位では原理的に配分できないから。集計API
   * （`GET /admin/costs`）が月ごとに超過分を計上する。
   */
  deliveryBytes: number;
  /** 出力動画のS3保管対象バイト数（元解像度版＋720p版）。 */
  storedBytes: number;
  /**
   * `outputBytes`/`outputBytes720p`が記録されておらず、動画サイズが不明のまま
   * 0として扱われたか（このフィールド追加より前の旧ジョブ）。true のとき
   * `s3Storage`と`deliveryBytes`は過小になる。
   */
  outputSizeUnknown: boolean;
  /**
   * リージョン間で転送したと見なしたバイト数（Issue #296）。一次リージョン
   * （`COST_PRICING_REGION`）で動いたジョブ・自宅ワーカーでは0。
   */
  interRegionTransferBytes: number;
  /**
   * `interRegionTransferBytes`の一部に、実測値ではなくフォールバック値
   * （`FALLBACK_TITLE_ASSETS_BYTES`や出力動画サイズでの代用）が混ざっているか。
   */
  interRegionTransferEstimated: boolean;
}

/**
 * インスタンスタイプ（例 `c7i.2xlarge`）からサイズ帯を取り出す。
 *
 * GPU系（`g6f.*`、Issue #241）はCPU系の`.xlarge`/`.2xlarge`/`.4xlarge`とは別の価格帯
 * （`gpu`）を持つため、末尾一致より先にファミリ名で判定する。
 */
function sizeClassOf(instanceType: string): keyof typeof FALLBACK_SPOT_PRICE_USD_PER_HOUR {
  if (instanceType.startsWith("g6f.")) {
    return "gpu";
  }
  if (instanceType.startsWith("g6.")) {
    return "gpuFull";
  }
  if (instanceType.endsWith(".4xlarge")) {
    return "4xlarge";
  }
  return instanceType.endsWith(".2xlarge") ? "2xlarge" : "xlarge";
}

/**
 * ジョブからサイズ帯を推定する。インスタンスタイプがまだ記録されていない段階（`launching`）や、
 * リトライでリセットされた場合（`retryJob.ts`）に使われる。
 *
 * 最後に割り当てを試みた段（`recordingStepId`）、無ければ次に試す段（`recordingPlan.ts`）の
 * 第一候補のインスタンスタイプから決める。自宅ワーカーの段なら、その次のEC2の段で見積もる。
 * GPUの段は`id`だけで決める——配列から外した段（`gpu:eu-north-1`、`docs/decisions/0093`）で動いた
 * 過去のジョブも、GPUの単価で見積もるため。
 */
function sizeClassOfJob(
  job: Pick<JobCostInput, "game" | "capacityExhaustedTargets" | "recordingStepId" | "experiment">,
): keyof typeof FALLBACK_SPOT_PRICE_USD_PER_HOUR {
  if (job.recordingStepId?.startsWith("gpu:")) {
    return "gpu";
  }
  const plan = recordingPlanOf(job);
  const current =
    plan.find((step) => step.id === job.recordingStepId) ?? currentRecordingStep(job) ?? plan[0];
  const from = current ? plan.indexOf(current) : 0;
  const ec2Step = plan.slice(from).find((step) => step.kind === "ec2");
  const instanceType = ec2Step?.kind === "ec2" ? ec2Step.instanceTypes[0] : undefined;
  return instanceType ? sizeClassOf(instanceType) : "xlarge";
}

function resolveSpotPrice(job: JobCostInput): {
  price: number;
  source: SpotPriceSource;
} {
  if (job.spotPricePerHour !== null && job.spotPricePerHour > 0) {
    return { price: job.spotPricePerHour, source: "recorded" };
  }
  if (job.instanceType !== null) {
    return {
      price: FALLBACK_SPOT_PRICE_USD_PER_HOUR[sizeClassOf(job.instanceType)],
      source: "fallback-instance-type",
    };
  }
  return {
    price: FALLBACK_SPOT_PRICE_USD_PER_HOUR[sizeClassOfJob(job)],
    source: "fallback-game",
  };
}

/** パース不能なら null（旧レコードや手で壊されたレコードで落ちないように）。 */
function parseTime(iso: string | null): number | null {
  if (iso === null) {
    return null;
  }
  const value = Date.parse(iso);
  return Number.isNaN(value) ? null : value;
}

/**
 * EC2が一度でも起動したか。`launchedAt`はこのフィールド追加より後のジョブしか
 * 持たないため、旧ジョブでも「起動した痕跡」（インスタンスID・出力・録画以降の
 * status）から判定できるようにする。ここで false なら EC2/EBS/IPv4 のコストは0。
 */
function hasEverLaunched(job: JobCostInput): boolean {
  return (
    job.launchedAt !== null ||
    job.instanceId !== null ||
    job.outputPath !== null ||
    job.outputPath720p !== null ||
    job.status === "launching" ||
    job.status === "recording" ||
    job.status === "converting" ||
    job.status === "uploading" ||
    job.status === "done"
  );
}

/**
 * 課金対象のEC2稼働時間（秒）を求める。
 *
 * 起点は`launchedAt`（＝最初にEC2を起動した時刻）。終点は完了ジョブなら`doneAt`、
 * 失敗ジョブなら`updatedAt`（最後のハートビート＝概ね失敗確定時刻）、実行中なら
 * 現在時刻。
 *
 * **リトライを跨いだ実時間をそのまま課金時間と見なす**。厳密には試行と試行の
 * 間（インフラ側の`WaitBeforeCheck`の3分など）はEC2が動いておらず、そのぶん
 * 過大評価になる。試行ごとの正確な稼働区間を持つにはLaunch/Terminateの時刻を
 * 全試行ぶん記録する必要があり、月1000ジョブ規模の運用把握という目的に対して
 * 割に合わないため、**過大側に倒れる単純なモデル**を選んでいる。
 */
function resolveBilledSeconds(
  job: JobCostInput,
  now: number,
): { seconds: number; source: BilledDurationSource } {
  // 自宅ワーカー(Issue #49)はEC2を1台も起動していないため、稼働時間に比例する
  // 項目(EC2 Spot/EBS/IPv4)はすべて0になる。`hasEverLaunched`より先に判定すること
  // (statusがrecording等になっている＝「起動した痕跡がある」と誤判定されるため)。
  if (job.workerKind === "home") {
    return { seconds: 0, source: "home-worker" };
  }

  if (!hasEverLaunched(job)) {
    return { seconds: 0, source: "not-launched" };
  }

  const start = parseTime(job.launchedAt);
  if (start === null) {
    return { seconds: FALLBACK_BILLED_HOURS * 3600, source: "assumed" };
  }

  const isTerminal = job.status === "done" || job.status === "failed";
  const end = isTerminal ? (parseTime(job.doneAt) ?? parseTime(job.updatedAt) ?? now) : now;
  // 時計のずれや手で書き換えたレコードで負値にならないようにする。
  const seconds = Math.max(0, (end - start) / 1000);
  return { seconds, source: isTerminal ? "measured" : "running" };
}

/**
 * リージョン間で転送したバイト数を推定する（Issue #296）。
 *
 * ワーカーが`COST_PRICING_REGION`以外で動いた場合、次の読み書きがリージョンを跨ぎうる:
 *
 * - タイトル資産のダウンロード（`titleAssetsBytes`、未記録なら`FALLBACK_TITLE_ASSETS_BYTES`）
 * - 生動画チェックポイントのアップロード（`rawCheckpointBytes`、未記録なら元解像度版の
 *   出力サイズで代用）
 * - 出力動画（元解像度版・720p版）のアップロード。Issue #494以降は`outputPath`がチェックポイント
 *   そのものなので二重に数えることになるが、リージョンを跨ぐジョブはそれより前にしか無い
 *
 * Issue #313（`docs/decisions/0062`）からフォールバックの撤去（`docs/decisions/0093`）までの
 * フォールバック先のワーカーは、そのリージョンのタイトル資産レプリカから読み、そのリージョンの
 * 出力バケットへ書いたので、どちらも跨がない。
 * どのバケットを使ったかはワーカーが記録する（`titleAssetsRegion`・`outputRegion`）。
 * 属性が無い（それより前のジョブ）なら一次リージョンのバケットを使ったものとみなす。
 * チェックポイントと出力は`outputRegion`で一括して判定する——リトライでリージョンが
 * 変わり、別リージョンのチェックポイントを読み戻した分は記録が無いため数えない。
 *
 * ECRイメージはフォールバック先リージョンのレプリカからpullしていたのでジョブ単位の
 * 転送は無い（レプリケーション自体の転送はpushごとの固定費で、ジョブへ配分できない）。
 * リプレイ・進捗スクリーンショット・ログ・DynamoDB/Step Functionsの通信は数MB以下で
 * 無視する。**リトライを跨いだ重複ダウンロードは数えない**（`resolveBilledSeconds`と
 * 同じく、試行ごとの記録を持たない単純なモデル）ため、フォールバック先で何度も
 * 再試行したジョブでは過小になる。
 */
function resolveInterRegionTransfer(job: JobCostInput): { bytes: number; estimated: boolean } {
  if (
    job.workerKind === "home" ||
    job.workerRegion === undefined ||
    job.workerRegion === COST_PRICING_REGION
  ) {
    return { bytes: 0, estimated: false };
  }
  const workerRegion = job.workerRegion;
  const titleAssetsCrossed = (job.titleAssetsRegion ?? COST_PRICING_REGION) !== workerRegion;
  const outputsCrossed = (job.outputRegion ?? COST_PRICING_REGION) !== workerRegion;

  let bytes = 0;
  let estimated = false;
  if (titleAssetsCrossed) {
    bytes += job.titleAssetsBytes ?? FALLBACK_TITLE_ASSETS_BYTES;
    estimated ||= job.titleAssetsBytes === undefined;
  }
  if (outputsCrossed) {
    bytes += job.rawCheckpointBytes ?? job.outputBytes ?? 0;
    bytes += (job.outputBytes ?? 0) + (job.outputBytes720p ?? 0);
    estimated ||= job.rawCheckpointBytes === undefined && job.outputBytes !== null;
  }
  return { bytes, estimated };
}

/**
 * ジョブ1件のコストを推定する。純関数（`now`を明示的に受け取る）にしてあるのは、
 * 実行中ジョブの推定値が呼び出しごとに揺れるのをテストで固定できるようにするため。
 */
export function estimateJobCost(job: JobCostInput, now: Date = new Date()): JobCostEstimate {
  const { seconds: billedSeconds, source: billedDurationSource } = resolveBilledSeconds(
    job,
    now.getTime(),
  );
  const billedHours = billedSeconds / 3600;
  const { price: spotPricePerHour, source: spotPriceSource } = resolveSpotPrice(job);

  const storedBytes = (job.outputBytes ?? 0) + (job.outputBytes720p ?? 0);
  // 出力パスはあるのにサイズが無い＝旧ジョブ（ワーカーがサイズを記録する前に完了した）。
  const outputSizeUnknown =
    (job.outputPath !== null && job.outputBytes === null) ||
    (job.outputPath720p !== null && job.outputBytes720p === null);
  const interRegion = resolveInterRegionTransfer(job);

  const breakdown: CostBreakdown = {
    ec2Spot: spotPricePerHour * billedHours,
    ebs: WORKER_ROOT_VOLUME_GIB * EBS_GP3_USD_PER_GB_MONTH * (billedHours / HOURS_PER_MONTH),
    publicIpv4: PUBLIC_IPV4_USD_PER_HOUR * billedHours,
    // 出力はライフサイクルルールで`OUTPUT_RETENTION_DAYS`日後に消えるため、
    // 保管料はその期間ぶんだけを計上する（それ以上は課金されない）。
    s3Storage:
      (storedBytes / BYTES_PER_GB) *
      S3_STANDARD_USD_PER_GB_MONTH *
      ((OUTPUT_RETENTION_DAYS * 24) / HOURS_PER_MONTH),
    misc: MISC_USD_PER_JOB,
    interRegionTransfer: (interRegion.bytes / BYTES_PER_GB) * INTER_REGION_TRANSFER_USD_PER_GB,
  };

  return {
    breakdown,
    totalUsd: sumCostBreakdown(breakdown),
    billedSeconds,
    billedDurationSource,
    spotPricePerHour,
    spotPriceSource,
    deliveryBytes: job.outputBytes720p ?? job.outputBytes ?? 0,
    storedBytes,
    outputSizeUnknown,
    interRegionTransferBytes: interRegion.bytes,
    interRegionTransferEstimated: interRegion.estimated,
  };
}

/** コスト集計の粒度（`GET /admin/costs?granularity=`）。 */
export const COST_GRANULARITIES = ["daily", "weekly", "monthly"] as const;
export type CostGranularity = (typeof COST_GRANULARITIES)[number];

/**
 * 集計のバケットキーを求める。**すべてUTC基準**。AWSの請求自体がUTC日付で
 * 区切られるうえ、`JobRecord`の時刻もすべてUTCのISO 8601なので、ローカル
 * タイムゾーンを持ち込まないほうが請求書と突き合わせやすい。
 *
 * - daily: `YYYY-MM-DD`
 * - weekly: その週の月曜日の `YYYY-MM-DD`（ISO 8601の週の始まり）
 * - monthly: `YYYY-MM`
 */
export function costBucketKey(date: Date, granularity: CostGranularity): string {
  const iso = date.toISOString();
  if (granularity === "monthly") {
    return iso.slice(0, 7);
  }
  if (granularity === "daily") {
    return iso.slice(0, 10);
  }
  // getUTCDay(): 0=日曜。月曜始まりにするため日曜を7として扱う。
  const dayOfWeek = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
  const monday = new Date(date.getTime());
  monday.setUTCDate(monday.getUTCDate() - (dayOfWeek - 1));
  return monday.toISOString().slice(0, 10);
}

/**
 * CloudFrontの月次配信量から課金額を推定する。無料枠(1TB/月)を超えた分だけに
 * 単価を掛ける。無料枠はアカウント単位のため、Sattori以外の配信がある場合は
 * 過小評価になる点に注意。
 */
export function estimateCloudFrontCost(deliveryBytes: number): {
  deliveryGb: number;
  overageGb: number;
  usd: number;
} {
  const deliveryGb = deliveryBytes / BYTES_PER_GB;
  const overageGb = Math.max(0, deliveryGb - CLOUDFRONT_FREE_TIER_GB_PER_MONTH);
  return { deliveryGb, overageGb, usd: overageGb * CLOUDFRONT_USD_PER_GB };
}
