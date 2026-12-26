import { TH06NC_LANGUAGE_GAME_ID, th06ncLanguageOf } from "@sattori/shared";
import type {
  AdminJobRecord,
  JobRecord,
  RedactedWorkerEnvironment,
  WorkerEnvironment,
} from "@sattori/shared";
import type { ApiConfig } from "./config.js";

/** `buildWorkerEnv()` の、ジョブレコードからは決まらない起動側の都合。 */
export interface WorkerEnvOptions {
  /**
   * EC2 Spot中断監視(`worker/interruption_watcher.py`)を起動するか（Issue #96）。
   * IMDS（`http://169.254.169.254`）はEC2にしか存在しないため、自宅ワーカーで
   * trueを渡すと7秒周期でタイムアウトし続けるログノイズになる。**EC2起動側だけが
   * trueを渡す** —— 呼び出し側（`ec2.buildUserData`/`handlers/sfn/launch.ts`）が
   * 割り当て先に応じて決める。
   */
  spotInterruptionWatch: boolean;
}

/**
 * 録画ワーカーコンテナ（`worker/entrypoint.py`）へ渡す環境変数一式を組み立てる。
 *
 * **EC2 Fleet で起動する場合と自宅ワーカー（Issue #49）がclaimする場合で、ここを
 * 共有する**のが要点。EC2では `buildUserData()` が `docker run -e` へ展開し、
 * 自宅ワーカーではオファーに添えて `JobRecord.homeWorkerEnv` へ書き、デーモンが
 * そのまま `docker run` へ渡す。ワーカー側は「自分がどこで動いているか」を一切
 * 知らずに済み、環境差分はすべてこの関数の出力の違いとして表現される。
 */
export function buildWorkerEnv(
  config: ApiConfig,
  job: JobRecord,
  taskToken: string,
  options: WorkerEnvOptions,
): WorkerEnvironment {
  // バケットはすべて一次リージョンにある。`*_REGION`・`CHECKPOINT_*`は、出力バケットが複数リージョンに
  // あった頃（`docs/decisions/0062`、撤去は`0093`）からのワーカーとの契約で、今は常に同じ値になる。
  const env: WorkerEnvironment = {
    AWS_DEFAULT_REGION: config.ec2.region,
    AWS_REGION: config.ec2.region,
    JOB_ID: job.jobId,
    GAME: job.game,
    REPLAY_BUCKET: config.uploadBucket,
    REPLAY_KEY: job.replayKey,
    OUTPUT_BUCKET: config.outputBucket,
    OUTPUT_BUCKET_REGION: config.ec2.region,
    CHECKPOINT_BUCKET: config.outputBucket,
    CHECKPOINT_BUCKET_REGION: config.ec2.region,
    TITLE_ASSETS_BUCKET: config.titleAssetsBucket,
    TITLE_ASSETS_BUCKET_REGION: config.ec2.region,
    JOBS_TABLE: config.jobsTable,
    WATERMARK: job.options.watermark ? "1" : "0",
    TASK_TOKEN: taskToken,
    // フレーム同期の指定。今のワーカーは見ない（録画はフレーム同期だけ、`docs/decisions/0099`）が、
    // それより前のイメージは無指定だと実時間で録るので、新しいイメージがEC2と自宅の両方へ
    // 行き渡るまで渡し続ける。
    CAPTURE_MODE: "frame_sync",
  };
  if (job.estimatedDurationSeconds !== null) {
    // ワーカーの録画進捗率算出用の参考値（取得できていなければ付与しない）。
    env.EXPECTED_DURATION_SECONDS = String(job.estimatedDurationSeconds);
  }
  if (job.replayInfo?.score !== undefined && job.replayInfo?.score !== null) {
    // リプレイずれの事後検証（Issue #103）用の期待スコア（画面表示値）。
    // ワーカーはMODが読んだゲーム内スコアをこれと突き合わせ、一致しなければ
    // `JobRecord.desyncDetected` を true にする
    // （`worker/recording/modlog.py` の `check_replay_desync()`）。
    env.EXPECTED_SCORE = String(job.replayInfo.score);
  }
  if (job.replayInfo?.finalStageScore !== undefined && job.replayInfo?.finalStageScore !== null) {
    // 最終ステージのステージ記録のスコア。ヘッダのスコアと食い違うリプレイ（th06系）で、
    // どちらかに一致すればずれ無しとみなす（`check_replay_desync()`）。値の意味がタイトルで違い、
    // 照合に使ってよいかはワーカーが判断するので、ここではタイトルを見ずに渡す（`docs/decisions/0094`）。
    env.EXPECTED_FINAL_STAGE_SCORE = String(job.replayInfo.finalStageScore);
  }
  if (options.spotInterruptionWatch) {
    env.SPOT_INTERRUPTION_WATCH = "1";
  }
  if (job.options.th10BugfixMarisaB) {
    // th10「バグマリ」修正オプション（Issue #75）。EC2/自宅どちらでも
    // 実時間コストは変わらない（VsyncPatchの`vpatch.ini`を録画直前に書き換えるだけ）ため、
    // `WorkerEnvOptions`を経由せず`job.options`から直接読む——割り当て先に応じて
    // 呼び出し側が値を変える必要が無い。
    env.TH10_BUGFIX_MARISA_B = "1";
  }
  if (job.game === TH06NC_LANGUAGE_GAME_ID) {
    // th06ncの表示言語（Issue #378）。日本語も明示して渡す（ワーカーの既定と二重になるが、
    // 管理画面で「このジョブは何語で録るか」が環境変数から読める方が調べやすい）。
    env.TH06NC_LANGUAGE = th06ncLanguageOf(job.options);
  }
  return env;
}

/**
 * `buildWorkerEnv()` の結果のうち `TASK_TOKEN` を伏せたコピー。ログや
 * 管理画面の表示にそのまま出すと、Step Functions の実行を任意に成功/失敗させられる
 * トークンが漏れるため、外へ出す経路では必ずこれを通す。
 *
 * 「必ず通す」を散文の約束で済ませていた結果 `GET /admin/jobs/{id}` が生きた
 * トークンをそのまま返していたため、**戻り値の型で表明する**方式に変えてある
 * （`RedactedWorkerEnvironment`。外へ出す型はそちらしか受け付けない）。
 */
export function redactWorkerEnv(env: WorkerEnvironment): RedactedWorkerEnvironment {
  const { TASK_TOKEN: _taskToken, ...rest } = env;
  // `WorkerEnvironment` は `Record<string, string>` なので、分割代入の残りにも
  // インデックスシグネチャが残り「TASK_TOKENを含みうる型」のままになる。実体からは
  // 確実に落ちているため、型を絞るのはこの1箇所だけに許す。
  return rest as RedactedWorkerEnvironment;
}

/**
 * ジョブレコードを管理APIのレスポンス用に整える（`homeWorkerEnv` の
 * `TASK_TOKEN` を伏せるだけ）。管理APIは `JobRecord` をあえて絞り込まない方針
 * （`AdminJobRecord` のコメント参照）なので、ここでフィールドを間引かないこと。
 */
export function toAdminJobRecord(job: JobRecord): AdminJobRecord {
  const { homeWorkerEnv, ...rest } = job;
  return homeWorkerEnv === undefined
    ? rest
    : { ...rest, homeWorkerEnv: redactWorkerEnv(homeWorkerEnv) };
}
