#!/usr/bin/env python3
"""Sattori 録画ワーカーのエントリポイント。

EC2 Fleet インスタンスの UserData から `docker run` で起動される。処理の流れ:
  1. 生動画チェックポイント(`CHECKPOINT_BUCKET`の`videos/{jobId}.mp4`。前回の試行が
     別リージョンで動いていれば、そのリージョンの出力バケット)の有無を確認する。既にあれば
     「変換から再開」(録画をスキップし、S3から生動画をダウンロードする)。これは
     録画完了後・変換中にSpot中断でリトライになった場合、録画からやり直さず変換だけ
     再実行できるようにするためのもの(Issue #11)。併せてDynamoDBのジョブレコードも
     確認し、既に`done`なら完了済みジョブの重複実行として何もせず成功通知する。
  2. (通常経路) GAME環境変数に応じたタイトル固有アセット(ゲーム本体+WINEPREFIX+MOD)が
     未展開ならS3からダウンロード・展開(title_assets.py、Issue #22。ワーカーイメージ
     自体はタイトル数に依存しない共通部分のみで構成し、タイトル固有アセットは実行時に
     取得する) → S3からリプレイをダウンロード → recording状態 → GAMEに応じた
     record_{game}.py(recording/パッケージの共通録画パイプラインを使う、Issue #13)
     で録画(ProgressReporterが録画中のスクリーンショット/進捗をS3・DynamoDBへ反映する)
  3. 録画完了直後、生動画をS3へアップロードしoutputPathを保存(=チェックポイント。
     配信版のカット範囲もオブジェクトメタデータとして添える、Issue #266) →
     status を converting に更新(併せてリプレイずれの事後検証結果 desyncDetected、
     タイムアウト打ち切りの有無 timedOut も書き込む。Issue #103・#161。
     recording.modlog.check_replay_desync() / recording.pipeline.attempt_recording() 参照)
  4. 配信用変換(リプレイ再生区間外のカット・等倍への戻し・解像度合わせ・ウォーターマーク
     合成を1パスで。進捗%を10秒間隔程度で報告)
  5. status を uploading に更新(アップロード予定バイト数 uploadTotalBytes を同時に
     記録、Issue #202) → 変換後動画をS3へアップロード(転送済みバイト数を progress
     として10秒間隔程度で報告、フロント側の実進捗バー・残り時間推定に使う) →
     配信版動画の90%地点のフレームをposter画像として切り出しS3へアップロード
     (Issue #171、`convert.extract_poster_frame()`。失敗してもジョブは失敗させず、
     プレビュープレイヤーのposterは従来どおり進捗中スクリーンショットへフォール
     バックする) → status を done に更新 → 生動画のチェックポイントを削除。出力が1本か
     2本かは録画の内容で決まる(`convert.needs_separate_raw_output()`、下記 convert_and_upload)

バックグラウンドでは2つのスレッドが動く。TaskHeartbeat は Step Functions へ60秒間隔で
`SendTaskHeartbeat` を送り、ワーカーが生きていることを知らせる(Issue #49。自宅ワーカーの
停電・回線断はAWS側から観測できないため、これが唯一の死活監視になる)。もう1つ、
InterruptionWatcher が Spot中断通知(実際に発効する2分前通知)を
監視する。IMDSが無い自宅ワーカーでは起動しない(`SPOT_INTERRUPTION_WATCH`環境変数、
Issue #96)。検知次第 taskToken 経由で Step Functions に早期失敗通知する(60分のタイムアウトを
待たずに新インスタンスでのリトライを開始させるため)。録画/変換処理自体はそのまま
続行する(中断が実際に発効するまで、できるところまで進める)。リバランス推奨(発効するとは
限らない予測的シグナル)は失敗扱いにせずログにのみ記録し処理を継続する(EC2 Fleetの
AllocationStrategyがコスト優先の`lowest-price`固定でリバランス推奨自体は起きやすいため、
そのまま早期失敗の合図にすると不要なリトライが増えてしまう)。

成功/失敗の確定は DynamoDB の status 更新とは別に、taskToken 経由の
SendTaskSuccess/SendTaskFailure で Step Functions にも通知する。

ジョブ固有の値はすべて環境変数で渡される(apps/api の ec2.buildUserData /
handlers/sfn/launch.ts 参照)。
"""
import json
import os
import subprocess
import sys
import threading
import time

import boto3

import pulse
from convert import (
    convert_for_delivery,
    extract_poster_frame,
    needs_separate_raw_output,
    probe_resolution,
)
from interruption_watcher import InterruptionWatcher
from progress_reporter import ProgressReporter
from recording import gpu_worker, recording_time_scale
from status import get_job, update_progress, update_status
from task_heartbeat import TaskHeartbeat
from title_assets import ensure_title_assets

JOB_ID = os.environ["JOB_ID"]
GAME = os.environ.get("GAME", "th07")
REPLAY_BUCKET = os.environ["REPLAY_BUCKET"]
REPLAY_KEY = os.environ["REPLAY_KEY"]
OUTPUT_BUCKET = os.environ["OUTPUT_BUCKET"]
TITLE_ASSETS_BUCKET = os.environ["TITLE_ASSETS_BUCKET"]
# 各バケットのリージョン(Issue #313)。GPUの容量不足フォールバック先で動くときは、起動側が
# そのリージョンの出力バケット・タイトル資産レプリカを渡す(`apps/api/src/workerEnv.ts`)。
# ワーカーは渡されたリージョンでS3クライアントを作るだけで、自分がどこにいるかは知らない
# (AGENTS.md §3)。未設定(この変数の追加前のLaunch Lambda)なら`AWS_REGION`のクライアントを使う。
OUTPUT_BUCKET_REGION = os.environ.get("OUTPUT_BUCKET_REGION") or None
TITLE_ASSETS_BUCKET_REGION = os.environ.get("TITLE_ASSETS_BUCKET_REGION") or None
# 変換から再開するときに読む生データのチェックポイントの置き場。前回の試行が別リージョンで
# 動いていれば、そのリージョンの出力バケットを指す(リトライでリージョンは固定しない、
# `docs/decisions/0061`)。読み戻したあとの出力は自分のリージョン(`OUTPUT_BUCKET`)へ書き、
# チェックポイントはこちらから消す。
CHECKPOINT_BUCKET = os.environ.get("CHECKPOINT_BUCKET") or OUTPUT_BUCKET
CHECKPOINT_BUCKET_REGION = os.environ.get("CHECKPOINT_BUCKET_REGION") or OUTPUT_BUCKET_REGION
WATERMARK = os.environ.get("WATERMARK", "1") == "1"
# EC2 Fleetでのみ有効(Issue #96)。IMDSが無い自宅ワーカーでは`SPOT_INTERRUPTION_WATCH`が
# 渡されず、常にタイムアウトし続けるだけの`InterruptionWatcher`を起動しない
# (`apps/api/src/workerEnv.ts`の`spotInterruptionWatch`が起動側の判断を渡す)。
SPOT_INTERRUPTION_WATCH = os.environ.get("SPOT_INTERRUPTION_WATCH", "0") == "1"
TASK_TOKEN = os.environ.get("TASK_TOKEN")
EXPECTED_DURATION_SECONDS = os.environ.get("EXPECTED_DURATION_SECONDS")
# リプレイファイルに記録された最終スコア(画面表示値)。apps/api/src/workerEnv.tsが
# job.replayInfo.scoreから転記する(未取得なら未設定)。リプレイずれの事後検証
# (Issue #103、recording.modlog.check_replay_desync())に使う。
EXPECTED_SCORE = os.environ.get("EXPECTED_SCORE")
# 最終ステージのステージ記録のスコア(画面表示値、`replayInfo.finalStageScore`)。ヘッダのスコアと
# 食い違うリプレイ(th06系等)で、どちらに一致してもずれ無しとみなすために使う。
EXPECTED_FINAL_STAGE_SCORE = os.environ.get("EXPECTED_FINAL_STAGE_SCORE")

REPO = "/app"
WORK_DIR = f"/app/runs/{JOB_ID}"
REPLAY_PATH = f"{WORK_DIR}/upload.rpy"
OUTPUT_VIDEO = f"{WORK_DIR}/video.mp4"
OUTPUT_VIDEO_DELIVERY = f"{WORK_DIR}/video_delivery.mp4"
OUTPUT_POSTER = f"{WORK_DIR}/poster.jpg"
PROGRESS_DIR = f"{WORK_DIR}/progress"
# 録画試行を破棄した際の最終フレーム(調査用の証跡、Issue #159)の書き出し先。
# record_thNN.py(recording.artifacts.save_diagnostics_snapshot())が書き、progress/と
# 違い頻繁な更新が無いため常駐スレッドは持たず、record()完了後にまとめてS3へ
# アップロードする(upload_diagnostics_snapshots_if_present()参照)。
DIAGNOSTICS_DIR = f"{WORK_DIR}/diagnostics"
# リプレイずれ検証(Issue #103)の結果。record_thNN.pyは別プロセスのため、戻り値を
# ファイル経由で受け渡す(recording.artifacts.write_desync_result()が書く)。
DESYNC_RESULT_PATH = f"{WORK_DIR}/desync_result.json"
# リプレイ終了を検知できずタイムアウトで打ち切られたか(Issue #161)の結果。
# DESYNC_RESULT_PATHと同じくrecording.artifacts.write_timeout_result()がファイル経由で書く。
TIMEOUT_RESULT_PATH = f"{WORK_DIR}/timeout_result.json"
# 配信版でカットする範囲(Issue #266、recording/cut.py)。recording.artifacts.write_cut_result()が書く。
CUT_RESULT_PATH = f"{WORK_DIR}/cut_result.json"
# 元の解像度版(解像度が変わる等倍録画でのみ作る、convert.needs_separate_raw_output())。
OUTPUT_VIDEO_RAW = f"{WORK_DIR}/video_raw.mp4"
# 出力オブジェクトキー。CloudFront はこのキーをパスとして配信する。
# `OUTPUT_KEY` は録画直後の生データ(チェックポイント)の置き場でもある。
# `_720p` という接尾辞は歴史的なもので、実際の解像度は録画によって変わる
# (720p・1080pに満たない録画をそのすぐ上へ引き上げる。`convert.py`参照)。
OUTPUT_KEY = f"videos/{JOB_ID}.mp4"
OUTPUT_KEY_DELIVERY = f"videos/{JOB_ID}_720p.mp4"
OUTPUT_KEY_POSTER = f"videos/{JOB_ID}_poster.jpg"
# 元の解像度版。カット済みなので生データのチェックポイント(`OUTPUT_KEY`)とは別物で、
# 別キーに置く(同じキーへ上書きすると、上書き後・done前に落ちたリトライが
# カット済みの動画をもう一度カットしてしまう)。
OUTPUT_KEY_RAW = f"videos/{JOB_ID}_raw.mp4"
# 生データのチェックポイントに添えるS3オブジェクトメタデータのキー。倍速録画
# (Issue #288)の生データは実時間が `time_scale` 倍に伸縮しており、等倍へ戻すにはその倍率が
# 要る。**環境変数から取り直してはいけない**: リトライ先に`FPS_LIMIT_TARGET_HZ`が渡らない
# と速度の違う動画をそのまま配信してしまう。倍率は生データ自身に添えて運ぶ(廃止した低速録画
# (Issue #391)のscale>1のチェックポイントからの再開もこれに依存するため、等倍化は残してある)。
TIME_SCALE_METADATA_KEY = "sattori-time-scale"
# 同じく、配信版でカットする範囲(Issue #266)も生データに添えて運ぶ。変換から再開した
# 試行は録画をしないので、カット範囲を自分では決められない。値は秒数の文字列で、
# カットしない側はキーごと付けない。
CUT_START_METADATA_KEY = "sattori-cut-start"
CUT_END_METADATA_KEY = "sattori-cut-end"
WATERMARK_ASSET = f"{REPO}/assets/watermark/watermark-60fps.webm"
# 配信用変換中のffmpeg生ログ(frame=/fps=/bitrate=等)の退避先。CloudWatch Logsには
# 全行流さず(Issue #58フォローアップ)、ここへ書き出してから完了後にS3(期限付き)へ
# アップロードする。CloudFrontでは配信しない診断用データのため、動画とは別プレフィックス
# にする(infra/lib/sattori-stack.tsで短めのライフサイクルルールを設定)。
FFMPEG_UPSCALE_LOG = f"{WORK_DIR}/ffmpeg_upscale.log"
FFMPEG_UPSCALE_LOG_KEY = f"worker-logs/{JOB_ID}/ffmpeg-upscale.log"
# 配信用動画アップロード中のon_progressコールバックを呼ぶ最小間隔(秒)。DynamoDBへの
# 書き込み頻度を抑える(convert.pyのPROGRESS_REPORT_INTERVAL_SECと同じ方針)。
UPLOAD_PROGRESS_REPORT_INTERVAL_SEC = 10.0

# GAME に応じたタイトル固有の録画スクリプト(Issue #13でth08、th06対応・th11対応で追加)。
# 辞書で明示的に許可した値のみを使うことで、job.game由来のGAME環境変数から
# 任意のパスを組み立てないようにする(値自体はapps/api側でisSupportedGameを
# 通過したものしかジョブ化されないが、念のための防御)。
RECORDING_SCRIPTS = {
    "th06": "record_th06.py",
    "th06c": "record_th06c.py",
    "th06nc": "record_th06nc.py",
    "th07": "record_th07.py",
    "th08": "record_th08.py",
    "th09": "record_th09.py",
    "th10": "record_th10.py",
    "th11": "record_th11.py",
    "th12": "record_th12.py",
    "th13": "record_th13.py",
    "th14": "record_th14.py",
    "th15": "record_th15.py",
    "th16": "record_th16.py",
    "th20": "record_th20.py",
    "th128": "record_th128.py",
}

_sfn = None
# taskTokenへの通知(SendTaskSuccess/SendTaskFailure)は一度きり。中断検知による
# 早期失敗通知と、main()末尾での成功/失敗通知が競合しないようにする。
_notified = threading.Event()


def log(msg):
    print(f"[entrypoint {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def _sfn_client():
    global _sfn
    if _sfn is None:
        _sfn = boto3.client("stepfunctions")
    return _sfn


def notify_task_result(success, error_message=None):
    if not TASK_TOKEN or _notified.is_set():
        return
    _notified.set()
    try:
        if success:
            _sfn_client().send_task_success(taskToken=TASK_TOKEN, output="{}")
        else:
            _sfn_client().send_task_failure(
                taskToken=TASK_TOKEN,
                error="WorkerFailed",
                cause=str(error_message or "")[:32000],
            )
    except Exception as err:  # noqa: BLE001 - 通知に失敗しても後続処理は止めない
        log(f"taskTokenへの通知に失敗しました(継続): {err}")


def on_interruption(reason, detail):
    """Spot中断通知(実際に発効する2分前通知)を検知した際のコールバック。
    録画/変換処理自体は止めず、Step Functions側だけ早期に失敗させて新インスタンス
    でのリトライを促す。リバランス推奨(発効するとは限らない予測的シグナル)では
    InterruptionWatcher 側がこのコールバックを呼ばないため、reason は常に
    "spot_interruption" になる。

    注: 通知後もこのインスタンスの処理は継続するため、taskToken 通知後に
    たまたま処理が完了するケースもあり得る。その場合でも taskToken は既に
    失敗として消費済みのため再度成功通知はしない(Step Functions側は別
    インスタンスで並行リトライ中)。HandleFailure Lambda がこの通知を受けて
    このインスタンスを速やかに terminate するため、二重完了の実害は限定的。
    """
    log(f"中断通知を検知しました: {reason} {detail}")
    notify_task_result(False, error_message=f"SpotInterrupted: {reason} {detail}")


def start_pulseaudio():
    # デーモンを起動するだけで、sink はここでは作らない。録音に使うジョブ専用の
    # null-sink は録画スクリプト側(recording.pipeline.record_with_retry →
    # pulse.job_sink)が作成・破棄する(Issue #48)。デフォルト sink(`auto_null`)には
    # 依存しない設計のため、専用 sink のロードに伴って `module-always-sink` が
    # `auto_null` を落としても実害はない(touhou-recorder reports/41)。
    log("pulseaudio を起動します")
    subprocess.run(["pulseaudio", "-D", "--exit-idle-time=-1", "--disallow-exit"], check=False)
    time.sleep(2.0)


def s3_client(region):
    """リージョンを指定したS3クライアント。`None`なら`AWS_REGION`のもの。

    別リージョンのバケットを既定リージョンのクライアントで扱うと、boto3はリダイレクトを
    追って動きはするが、毎回余計な往復が挟まる。リージョンが分かっているので明示する。
    """
    if region:
        return boto3.client("s3", region_name=region)
    return boto3.client("s3")


def download_replay(s3):
    log(f"リプレイをダウンロード: s3://{REPLAY_BUCKET}/{REPLAY_KEY}")
    s3.download_file(REPLAY_BUCKET, REPLAY_KEY, REPLAY_PATH)


def download_checkpoint_video(s3):
    log(f"生動画をダウンロード(変換から再開): s3://{CHECKPOINT_BUCKET}/{OUTPUT_KEY}")
    s3.download_file(CHECKPOINT_BUCKET, OUTPUT_KEY, OUTPUT_VIDEO)


def upload_video(s3, path, key, metadata=None, on_progress=None):
    """動画をS3へアップロードし、そのバイト数を返す。

    サイズは管理画面のコスト推定(Issue #60、packages/shared/src/cost.ts)で
    S3保管料とCloudFront配信量の入力になる。動画サイズは本サービスのコスト構造で
    最大のレバレッジ(docs/research/aws-region-cost-analysis.md §6)なので、平均値で丸めず
    ジョブ単位の実測をDynamoDBへ残す。

    on_progress が指定されていれば、転送済みバイト数の累計を
    UPLOAD_PROGRESS_REPORT_INTERVAL_SEC 秒間隔程度で呼び出す(Issue #202フォローアップ、
    アップロード中の実進捗表示・残り時間推定)。boto3の`Callback`はマルチパート
    アップロードのスレッドプールから並行に呼ばれる(チャンク単位、既定8MiB)ため、
    累計値の更新をロックで保護する。間引きはconvert.pyのffmpeg進捗報告と同じ方式で
    時間ベースに行うが、DynamoDBへの書き込み(on_progress)自体はロックの外で呼ぶ
    (ロック保持中にネットワークI/Oを挟むと他のアップロードスレッドを止めてしまうため)。
    最終チャンク到達時(transferred >= size)は間引かず必ず呼ぶ——呼び出し側が
    100%到達を確実に観測できるようにするため。EC2は同リージョンS3で転送が一瞬
    なため、この最終呼び出し以外の中間報告が一度も起きなくても実害は無い。
    """
    size = os.path.getsize(path)
    log(f"動画をアップロード: s3://{OUTPUT_BUCKET}/{key} ({size}バイト)")
    extra = {"ContentType": "video/mp4"}
    if metadata:
        extra["Metadata"] = metadata
    callback = None
    if on_progress is not None:
        lock = threading.Lock()
        state = {"transferred": 0, "last_reported": 0.0}

        def callback(bytes_amount):
            with lock:
                state["transferred"] += bytes_amount
                transferred = state["transferred"]
                now = time.monotonic()
                if transferred < size and now - state["last_reported"] < UPLOAD_PROGRESS_REPORT_INTERVAL_SEC:
                    return
                state["last_reported"] = now
            on_progress(transferred)

    upload_kwargs = {"ExtraArgs": extra}
    if callback is not None:
        upload_kwargs["Callback"] = callback
    s3.upload_file(path, OUTPUT_BUCKET, key, **upload_kwargs)
    return size


def upload_poster_if_extracted(s3):
    """配信版動画から切り出したposter画像(Issue #171)をS3へアップロードし、成功すれば
    そのキーを返す。抽出自体に失敗した場合は None を返すだけで、呼び出し側は
    `update_status` に poster_image_path を渡さず、posterを従来どおり進捗中の
    スクリーンショットへフォールバックさせる(ジョブ全体は失敗させない)。
    """
    if not extract_poster_frame(OUTPUT_VIDEO_DELIVERY, OUTPUT_POSTER, log=log):
        return None
    log(f"poster画像をアップロード: s3://{OUTPUT_BUCKET}/{OUTPUT_KEY_POSTER}")
    s3.upload_file(
        OUTPUT_POSTER, OUTPUT_BUCKET, OUTPUT_KEY_POSTER,
        ExtraArgs={"ContentType": "image/jpeg"},
    )
    return OUTPUT_KEY_POSTER


def raw_checkpoint_exists(s3):
    """変換から再開できる生データのチェックポイントがS3に在るか。

    **ジョブレコードの `outputPath` では判定できない**。完了時に `outputPath` は変換結果
    (配信版か元の解像度版)を指し、生データは削除される。完了済みのジョブが
    Step Functions にリトライされた場合(ハートビート途切れなどで、コンテナ自体は
    完走していたケース)に「`outputPath` があるから再開できる」と誤認すると、存在
    しない生データを取りに行って落ち、`done` を `failed` へ書き換えてしまう。
    実体の有無をS3へ直接聞くこと。

    取得に失敗した場合は「無い」とみなす。録画からやり直す分だけ実時間を捨てるが、
    出来上がるものは正しい。
    """
    try:
        s3.head_object(Bucket=CHECKPOINT_BUCKET, Key=OUTPUT_KEY)
        return True
    except Exception as err:  # noqa: BLE001 - 404も一時障害も「再開しない」に倒す
        log(f"生データのチェックポイントは見つかりませんでした(録画から開始): {err}")
        return False


def read_checkpoint_metadata(s3):
    """生データのチェックポイントに添えた (実時間スケール, カット範囲) を読む。

    実時間スケールの既定は1.0(等倍)、カット範囲の既定はカットしない。

    取得に失敗した場合も1.0・カット無しへ倒す。倍速・旧低速録画で録った生データを等倍とみなすと
    速度の違う動画を配信してしまうが、ここで例外にすると**変換から再開できる
    はずだったジョブを録画からやり直させる**ことになる。メタデータが欠けるのは
    このフィールド導入前のジョブか、S3の一時障害に限られるため、ログを残して
    続行する側に倒す。
    """
    try:
        head = s3.head_object(Bucket=CHECKPOINT_BUCKET, Key=OUTPUT_KEY)
    except Exception as err:  # noqa: BLE001 - 取得失敗で変換からの再開自体を諦めない
        log(f"生データのメタデータ取得に失敗しました(等倍・カット無しとして続行): {err}")
        return 1.0, dict(NO_CUT)
    metadata = head.get("Metadata") or {}
    raw = metadata.get(TIME_SCALE_METADATA_KEY)
    time_scale = 1.0
    if raw is None:
        log(f"生データに{TIME_SCALE_METADATA_KEY}が無いため等倍として扱います")
    else:
        try:
            time_scale = float(raw)
        except ValueError:
            log(f"生データの{TIME_SCALE_METADATA_KEY}を読めませんでした(等倍として続行): {raw!r}")
    cut = dict(NO_CUT)
    for key, metadata_key in (("startSec", CUT_START_METADATA_KEY), ("endSec", CUT_END_METADATA_KEY)):
        try:
            cut[key] = float(metadata[metadata_key]) if metadata_key in metadata else None
        except ValueError:
            log(f"生データの{metadata_key}を読めませんでした(その側はカットしません)")
    return time_scale, cut


def upload_diagnostics_snapshots_if_present(s3):
    """録画試行を破棄した際の最終フレーム(Issue #159)をS3へアップロードする(存在する
    場合のみ)。ユーザー向けプレビュー(`progress/`)とは別の調査用の証跡なので、
    別プレフィックス(`diagnostics/{jobId}/`)へ置く。record()が録画の成否を判定する前に
    呼ぶこと(失敗時こそ診断に必要なため)。アップロード自体の失敗はジョブ全体を
    失敗させない(upload_ffmpeg_upscale_log_if_present()と同じ方針)。
    """
    if not os.path.isdir(DIAGNOSTICS_DIR):
        return
    for filename in sorted(os.listdir(DIAGNOSTICS_DIR)):
        path = f"{DIAGNOSTICS_DIR}/{filename}"
        key = f"diagnostics/{JOB_ID}/{filename}"
        log(f"診断用スクリーンショットをアップロード: s3://{OUTPUT_BUCKET}/{key}")
        try:
            s3.upload_file(path, OUTPUT_BUCKET, key, ExtraArgs={"ContentType": "image/jpeg"})
        except Exception as err:  # noqa: BLE001 - 診断データのアップロード失敗でジョブ全体を失敗させない
            log(f"診断用スクリーンショットのアップロードに失敗しました(継続): {err}")


def upload_ffmpeg_upscale_log_if_present(s3):
    """720p変換のffmpeg生ログをS3へアップロードする(存在する場合のみ)。変換の
    成功/失敗どちらでも診断に使えるため、呼び出し側はconvert_for_delivery()の成否に
    かかわらず(finallyで)呼ぶ。アップロード自体の失敗はジョブ全体を失敗させない
    (診断データの欠落より、既に完了した変換結果を無駄にする方が損失が大きいため)。
    """
    if not os.path.exists(FFMPEG_UPSCALE_LOG):
        return
    log(f"ffmpeg変換ログをアップロード: s3://{OUTPUT_BUCKET}/{FFMPEG_UPSCALE_LOG_KEY}")
    try:
        s3.upload_file(
            FFMPEG_UPSCALE_LOG, OUTPUT_BUCKET, FFMPEG_UPSCALE_LOG_KEY,
            ExtraArgs={"ContentType": "text/plain; charset=utf-8"},
        )
    except Exception as err:  # noqa: BLE001 - 診断ログのアップロード失敗でジョブ全体を失敗させない
        log(f"ffmpeg変換ログのアップロードに失敗しました(継続): {err}")


def record(s3, *, title_assets_s3=None, replay_s3=None):
    """録画を実行し、完了直後に生動画をS3へチェックポイントとしてアップロードする。

    `s3`は出力バケット用のクライアント。タイトル資産・リプレイは別リージョンのバケットに
    ありうるため、それぞれのクライアントを渡す(省略時は`s3`)。
    """
    title_assets_bytes = ensure_title_assets(
        title_assets_s3 or s3, TITLE_ASSETS_BUCKET, GAME, log=log,
    )
    download_replay(replay_s3 or s3)
    start_pulseaudio()
    # リトライで再入した場合、progress には前の試行の値が残っている。status と同じ
    # 更新で 0 に戻し、「録画中 + 前の試行の進捗」が見える窓を作らない(Issue #108)。
    # タイトル資産のダウンロード量はリージョン間転送料の推定用(Issue #296、
    # ダウンロードしなかった場合は None で「触れない」)。
    update_status(
        JOB_ID, "recording", reset_progress=True, title_assets_bytes=title_assets_bytes,
    )

    script = RECORDING_SCRIPTS.get(GAME)
    if script is None:
        raise RuntimeError(f"対応していないタイトルです: game={GAME}")

    progress_reporter = ProgressReporter(s3, OUTPUT_BUCKET, JOB_ID, PROGRESS_DIR, log=log)
    progress_reporter.start()
    try:
        cmd = [
            "python3", f"{REPO}/{script}",
            "--replay-path", REPLAY_PATH,
            "--output", OUTPUT_VIDEO,
            "--progress-dir", PROGRESS_DIR,
            "--diagnostics-dir", DIAGNOSTICS_DIR,
            # 音声の録音先をこのジョブ専用のPulseAudio sinkに固定する(Issue #48)。
            # 1インスタンス=1ジョブのEC2 Fleetでは分離の必要はないが、コードパスを
            # 分岐させない方針のため常に渡す。
            "--pulse-sink", pulse.sink_name_for_job(JOB_ID),
        ]
        if EXPECTED_DURATION_SECONDS:
            cmd += ["--expected-duration-seconds", EXPECTED_DURATION_SECONDS]
        if EXPECTED_SCORE:
            cmd += ["--expected-score", EXPECTED_SCORE]
        if EXPECTED_FINAL_STAGE_SCORE:
            cmd += ["--final-stage-score", EXPECTED_FINAL_STAGE_SCORE]
        cmd += ["--desync-result-path", DESYNC_RESULT_PATH]
        cmd += ["--timeout-result-path", TIMEOUT_RESULT_PATH]
        cmd += ["--cut-result-path", CUT_RESULT_PATH]

        result = subprocess.run(cmd)
    finally:
        progress_reporter.stop()

    upload_diagnostics_snapshots_if_present(s3)

    if result.returncode != 0 or not os.path.exists(OUTPUT_VIDEO):
        raise RuntimeError(f"録画に失敗しました (exit_code={result.returncode})")

    # 変換前に生動画をチェックポイントとしてアップロードする。以降Spot中断で
    # リトライになっても、次の試行はここから(変換のみ)再開できる。
    # 倍速録画ならこの生データは実時間が伸縮した状態なので、等倍へ戻すのに
    # 要る倍率をオブジェクトメタデータとして添える(`TIME_SCALE_METADATA_KEY`参照)。
    time_scale = recording_time_scale()
    cut = read_cut_result()
    output_bytes = upload_video(
        s3, OUTPUT_VIDEO, OUTPUT_KEY,
        metadata={TIME_SCALE_METADATA_KEY: str(time_scale), **cut_to_metadata(cut)},
    )
    update_status(
        JOB_ID, "converting", output_path=OUTPUT_KEY, output_bytes=output_bytes,
        # `output_bytes` は done で配信用動画のサイズに上書きされるため、生動画
        # チェックポイントのサイズは別に残す(リージョン間転送料の推定用、Issue #296)。
        raw_checkpoint_bytes=output_bytes,
        # 録画フェーズ末尾の進捗(=リプレイ全長)を持ち越さない。status だけ先に
        # 書き換えると、変換フェーズの進捗が届くまでの数秒間「変換中 100%」に
        # 見えてしまう(Issue #108)。
        reset_progress=True,
        desync_detected=read_desync_result(),
        timed_out=read_timeout_result(),
    )
    return time_scale, cut


NO_CUT = {"startSec": None, "endSec": None}


def read_cut_result():
    """record_thNN.pyが書き出した配信版のカット範囲(Issue #266)を読む。

    読めなければカットしない(`NO_CUT`)。リプレイ区間外が残るだけで、動画としては正しい。
    """
    if not os.path.exists(CUT_RESULT_PATH):
        return dict(NO_CUT)
    try:
        with open(CUT_RESULT_PATH) as f:
            data = json.load(f)
        return {key: _as_seconds(data.get(key)) for key in NO_CUT}
    except (OSError, ValueError) as err:  # noqa: BLE001 - カット範囲の読み取り失敗でジョブは失敗させない
        log(f"カット範囲の読み取りに失敗しました(カットせず続行): {err}")
        return dict(NO_CUT)


def _as_seconds(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def cut_to_metadata(cut):
    metadata = {}
    if cut.get("startSec") is not None:
        metadata[CUT_START_METADATA_KEY] = f"{cut['startSec']:.6f}"
    if cut.get("endSec") is not None:
        metadata[CUT_END_METADATA_KEY] = f"{cut['endSec']:.6f}"
    return metadata


def read_desync_result():
    """record_thNN.pyが書き出したリプレイずれ検証結果(Issue #103)を読む。

    True/False が判明した場合のみ返し、未検証(ファイル無し・null)の場合は
    Noneを返す(update_status()はNoneなら`desyncDetected`属性に触れない)。
    """
    if not os.path.exists(DESYNC_RESULT_PATH):
        return None
    try:
        with open(DESYNC_RESULT_PATH) as f:
            data = json.load(f)
        detected = data.get("desyncDetected")
        return detected if isinstance(detected, bool) else None
    except (OSError, ValueError) as err:  # noqa: BLE001 - 診断結果の読み取り失敗でジョブは失敗させない
        log(f"リプレイずれ検証結果の読み取りに失敗しました(継続): {err}")
        return None


def read_timeout_result():
    """record_thNN.pyが書き出したタイムアウト打ち切り結果(Issue #161)を読む。

    read_desync_result()と同じ方式(True/False判明時のみ返し、それ以外はNone)。
    """
    if not os.path.exists(TIMEOUT_RESULT_PATH):
        return None
    try:
        with open(TIMEOUT_RESULT_PATH) as f:
            data = json.load(f)
        timed_out = data.get("timedOut")
        return timed_out if isinstance(timed_out, bool) else None
    except (OSError, ValueError) as err:  # noqa: BLE001 - 診断結果の読み取り失敗でジョブは失敗させない
        log(f"タイムアウト打ち切り結果の読み取りに失敗しました(継続): {err}")
        return None


def convert_and_upload(s3, time_scale, cut=NO_CUT, *, checkpoint_s3=None):
    """録画結果を配信用に変換し、S3とDynamoDBへ反映する。

    **録画後の再エンコードはこの1パスだけ**で、リプレイ区間外のカット(`cut`、Issue #266)・
    等倍への戻し(倍速録画)・解像度合わせ・ウォーターマーク合成をまとめて行う(`convert.py`)。

    出力が1本になるか2本になるかは録画の内容で決まる(`needs_separate_raw_output()`):

    - **2本**(解像度が変わる等倍録画。640x480のタイトルとth15/th20): 配信版と、同じ変換で作る
      元の解像度版(`OUTPUT_KEY_RAW`)。生データはカットされていないので、そのままは出さない。
    - **1本**(th06nc・倍速録画): 元の解像度版を別に出す意味が無い(解像度が同じでウォーター
      マークの有無しか違わない)か、等倍の速度でなくそのままでは配信できない。

    どちらも、**役目を終えた生データのチェックポイントはS3から消す**(消さないとジョブ
    あたりの保管量が増えたまま残り、CloudFrontの無料枠を圧迫する。AGENTS.md §6)。
    """
    # 変換フェーズの進捗をここから数え直す。上の record() から来た場合は
    # 「converting へ遷移した書き込み」が既に 0 へ戻しているが、生動画チェックポイント
    # からの再開(record() を丸ごと飛ばす経路)ではその書き込み自体が無く、前の試行の
    # 変換進捗が残ったままになる。status を伴う更新にしてあるのは、progress だけを
    # 単独で戻すと status との整合が一瞬崩れるため(Issue #108、status.py 参照)。
    update_status(JOB_ID, "converting", reset_progress=True)

    def on_convert_progress(seconds):
        update_progress(JOB_ID, round(seconds))

    width, height = probe_resolution(OUTPUT_VIDEO)
    separate_raw = needs_separate_raw_output(width, height, time_scale)

    try:
        convert_for_delivery(
            OUTPUT_VIDEO, OUTPUT_VIDEO_DELIVERY,
            time_scale=time_scale,
            cut_start=cut.get("startSec"), cut_end=cut.get("endSec"),
            raw_output_path=OUTPUT_VIDEO_RAW if separate_raw else None,
            watermark_path=WATERMARK_ASSET if WATERMARK else None,
            on_progress=on_convert_progress, log=log,
            ffmpeg_log_path=FFMPEG_UPSCALE_LOG,
            # GPUワーカーでは変換もNVENCへオフロードする(Issue #288、convert.py参照)。
            gpu_encode=gpu_worker(),
        )
    finally:
        # 変換の成否にかかわらずアップロードする(失敗時こそ診断に必要なため)。
        upload_ffmpeg_upscale_log_if_present(s3)

    # 変換済み動画のアップロードだけを独立したフェーズとして可視化する(Issue #202)。
    # EC2は同リージョンのS3へ一瞬でアップロードできるため実質素通りするだけだが、
    # 自宅ワーカーは動画サイズ・回線次第で数分かかり、その間ジョブページの進捗が
    # 「変換ほぼ完了」のまま止まって見えてしまう問題があった。ワーカー側で自宅/EC2を
    # 分岐させない方針(AGENTS.md)のため、この遷移自体は常に共通で行う。
    # upload_total_bytes はアップロード開始前(=転送前)に分かる値なので、実際の
    # バイト単位進捗(update_progress経由)が届く前からフロント側で残り時間を見積もれる
    # (`apps/web/src/hooks/jobProgressBudget.ts`、実測した自宅回線の速度は
    # docs/reports/2026-09-05-home-worker-upload-bandwidth.md)。
    upload_total_bytes = os.path.getsize(OUTPUT_VIDEO_DELIVERY)
    if separate_raw:
        upload_total_bytes += os.path.getsize(OUTPUT_VIDEO_RAW)
    update_status(JOB_ID, "uploading", reset_progress=True, upload_total_bytes=upload_total_bytes)
    delivery_bytes = upload_video(
        s3, OUTPUT_VIDEO_DELIVERY, OUTPUT_KEY_DELIVERY,
        on_progress=lambda transferred: update_progress(JOB_ID, transferred, unit="バイト"),
    )
    if separate_raw:
        raw_bytes = upload_video(
            s3, OUTPUT_VIDEO_RAW, OUTPUT_KEY_RAW,
            on_progress=lambda transferred: update_progress(JOB_ID, delivery_bytes + transferred, unit="バイト"),
        )
    poster_key = upload_poster_if_extracted(s3)
    if separate_raw:
        update_status(
            JOB_ID, "done",
            output_path=OUTPUT_KEY_RAW, output_path_720p=OUTPUT_KEY_DELIVERY,
            output_bytes=raw_bytes,
            output_bytes_720p=delivery_bytes,
            poster_image_path=poster_key,
        )
    else:
        # 1本に集約する場合。`outputPath` を変換結果へ差し替え、`outputPath720p` は
        # null のままにする(ページBのダウンロードボタンは `downloadUrl720p ?? downloadUrl`
        # のフォールバックでそのまま1本になる)。
        update_status(
            JOB_ID, "done",
            output_path=OUTPUT_KEY_DELIVERY,
            output_bytes=delivery_bytes,
            poster_image_path=poster_key,
        )
    # **`done` を確定させてから**生データを消す。順序を逆にすると、削除後・status更新前に
    # 落ちた場合に「outputPathの指すオブジェクトが無い」ジョブが残り、変換からの再開も
    # できなくなる。ここまで来ていれば再開はもう起こらないので、削除は純粋な後始末。
    delete_raw_checkpoint(checkpoint_s3 or s3)


def delete_raw_checkpoint(s3):
    """役目を終えた生データのチェックポイントをS3から削除する(失敗しても続行)。"""
    try:
        s3.delete_object(Bucket=CHECKPOINT_BUCKET, Key=OUTPUT_KEY)
        log(f"生データのチェックポイントを削除しました: s3://{CHECKPOINT_BUCKET}/{OUTPUT_KEY}")
    except Exception as err:  # noqa: BLE001 - 完了済みジョブを削除失敗で失敗扱いにしない
        # 残ってもライフサイクルルール(OUTPUT_RETENTION_DAYS日)でいずれ消える。
        log(f"生データのチェックポイント削除に失敗しました(継続): {err}")


def main():
    os.makedirs(WORK_DIR, exist_ok=True)
    # 出力(`s3`)・チェックポイント・タイトル資産は、それぞれのバケットのリージョンの
    # クライアントで扱う(Issue #313)。リプレイは常に一次リージョン(`AWS_REGION`)にある。
    s3 = s3_client(OUTPUT_BUCKET_REGION)
    checkpoint_s3 = s3_client(CHECKPOINT_BUCKET_REGION)
    title_assets_s3 = s3_client(TITLE_ASSETS_BUCKET_REGION)
    replay_s3 = s3_client(None)
    log(f"ジョブ開始 job_id={JOB_ID} game={GAME} watermark={WATERMARK}")

    watcher = InterruptionWatcher(on_interruption, log=log) if SPOT_INTERRUPTION_WATCH else None
    if watcher:
        watcher.start()

    # Step Functions への死活通知(Issue #49)。ジョブの最初から最後まで動かす
    # (録画中だけでなく、タイトル資産のダウンロードや720p変換の最中も対象)。
    heartbeat = TaskHeartbeat(TASK_TOKEN, log=log)
    heartbeat.start()

    try:
        job = get_job(JOB_ID)

        if job and job.get("status") == "done":
            # 完了済みジョブの重複実行。コンテナは完走していたのにハートビートが
            # 途切れて Step Functions がリトライした、という経路で起こりうる
            # (`home-worker/README.md` §3)。動画は既にS3にあり status も `done` な
            # ので、録画をやり直しても同じものが出来るだけ——実時間を数十分捨て、
            # 完了メールをもう一度飛ばす分だけ悪い。何もせず成功として通知する。
            log("ジョブは既に完了しています。録画をやり直さず成功として通知します")
        else:
            if raw_checkpoint_exists(checkpoint_s3):
                log("生動画チェックポイントを検出しました。変換から再開します")
                download_checkpoint_video(checkpoint_s3)
                # 録画時の実時間スケールとカット範囲は生データ自身に添えてある。環境変数から
                # 取り直すと、リトライ先で環境変数が違うと
                # 速度の違う動画のまま配信してしまう(`TIME_SCALE_METADATA_KEY`参照)。
                time_scale, cut = read_checkpoint_metadata(checkpoint_s3)
            else:
                time_scale, cut = record(s3, title_assets_s3=title_assets_s3, replay_s3=replay_s3)

            convert_and_upload(s3, time_scale, cut, checkpoint_s3=checkpoint_s3)

        log("ジョブ完了")
        if watcher:
            watcher.stop()
        heartbeat.stop()
        notify_task_result(True)
    except Exception as err:  # noqa: BLE001 - 失敗はすべて failed として記録する
        if watcher:
            watcher.stop()
        heartbeat.stop()
        log(f"ERROR: {err}")
        if not _notified.is_set():
            update_status(
                JOB_ID, "failed",
                error="録画処理中にエラーが発生しました", error_code="recording_failed",
            )
        notify_task_result(False, error_message=str(err))
        sys.exit(1)


if __name__ == "__main__":
    main()
