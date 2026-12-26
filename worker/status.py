"""ジョブ状態を DynamoDB (JOBS_TABLE) に反映するヘルパー。
API (apps/api) が作成したジョブレコードを、ワーカーが進行に応じて更新する。
status の値は packages/shared の JobStatus と一致させること。
"""
import datetime
import os
import threading

import boto3
from botocore.exceptions import ClientError

# boto3 リソースは遅延生成する。モジュール import 時に生成すると、リージョン
# 未設定（AWS_DEFAULT_REGION/AWS_REGION 無し）の環境で NoRegionError が発生し
# entrypoint 全体が import 段階でクラッシュしてしまうため（コンテナ実行時は
# UserData から AWS_DEFAULT_REGION を渡すが、防御的に遅延化しておく）。
_dynamodb = None
# 変換の進捗と生データのアップロード(Issue #263)が別スレッドから同時に書く。boto3のリソースは
# スレッドセーフでないので、Tableを作るところだけ直列にする(更新自体はスレッドセーフなclientが行う)。
_dynamodb_lock = threading.Lock()


def _table(name):
    global _dynamodb
    with _dynamodb_lock:
        if _dynamodb is None:
            _dynamodb = boto3.resource("dynamodb")
        return _dynamodb.Table(name)


def _env_region(name):
    """バケットのリージョンを表す環境変数(Issue #313)。未設定なら None。"""
    return os.environ.get(name) or None


def _now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def get_job(job_id):
    """ジョブレコード全体を取得する(存在しなければ None)。
    既に完了している(`done`)ジョブの重複実行かどうかを entrypoint.py が
    判定するために使う。変換から再開すべきかは**このレコードではなく**S3の
    生データチェックポイントの実体で判定する(`entrypoint.raw_checkpoint_exists()`)。
    """
    table_name = os.environ.get("JOBS_TABLE")
    if not table_name:
        print(f"[status] JOBS_TABLE 未設定のため取得スキップ: {job_id}", flush=True)
        return None
    table = _table(table_name)
    result = table.get_item(Key={"jobId": job_id})
    return result.get("Item")


def update_status(
    job_id, status, *,
    output_path=None, output_path_720p=None,
    output_bytes=None, output_bytes_720p=None,
    poster_image_path=None, upload_total_bytes=None,
    error=None, error_code=None, reset_progress=False,
    desync_detected=None, timed_out=None,
    title_assets_bytes=None,
):
    """ジョブの status(と任意で outputPath / outputPath720p / 出力サイズ / error)を更新する。

    poster_image_path は配信版動画から切り出したposter画像のS3オブジェクトキー
    (Issue #171、`convert.extract_poster_frame()`)。`status="done"`の更新でのみ渡される
    想定で、抽出に失敗した場合は呼び出し側がこの引数自体を渡さない(=他のNone許容
    引数と同じく「このフィールドには触れない」)。previewImagePathと違いdoneの
    プレビュープレイヤーのposter専用で、録画・変換中の進捗表示には使わない。

    desync_detected は録画終了時のスコアがリプレイの記録スコアと一致しなかった疑い
    (Issue #103、`recording.modlog.check_replay_desync()`)。True/False を渡した場合のみ
    書き込む(他の引数と同じくNoneは「このフィールドには触れない」を表す——
    検証できなかった場合は他の引数同様この引数自体を渡さないこと。JobRecord側の
    デフォルトが null=未検証なので、書かなくても意味は保たれる)。

    timed_out はリプレイ終了を検知できないままタイムアウトで打ち切られた録画か
    (Issue #161、`recording.framesync.attempt_recording_frame_sync()`の`classification == "timeout"`)。
    desync_detected と同じくTrue/Falseを渡した場合のみ書き込む。

    error_code は error（常に日本語固定の文言）に対応する機械可読コードで、
    フロントエンド（apps/web/src/i18n/apiErrors.ts）が `errors.<code>` へ翻訳する
    軸になる（Issue #138）。error を渡す呼び出しでは可能な限り併せて指定すること。

    output_bytes / output_bytes_720p は管理画面のコスト推定(Issue #60)の入力。

    title_assets_bytes はS3からダウンロードしたタイトル資産のバイト数(Issue #296)。管理画面の
    リージョン間転送料の推定にだけ使う。ワーカーは自分がどのリージョンで動いているかを
    知らないまま常に記録し、計上するかどうかはコスト推定側(`cost.ts`)が
    `workerRegion` を見て決める(ワーカー内にリージョンの分岐を作らない、AGENTS.md §3)。

    出力のパス(output_path・output_path_720p・poster_image_path)を書くときは、同じ更新で
    `outputRegion` に `OUTPUT_BUCKET_REGION` を書く(Issue #313)。title_assets_bytes を書くときは
    `titleAssetsRegion` に `TITLE_ASSETS_BUCKET_REGION` を書く。どちらも起動側が渡した値を
    写すだけで、ワーカーはリージョンを判断しない。パスとリージョンを1回の更新で書くので、
    APIが「別リージョンのバケットにあるパス」を読む瞬間は無い。環境変数が無ければ書かない
    (API側は欠損を一次リージョンとみなす)。

    upload_total_bytes は配信用動画のアップロード開始時点(転送前)に分かっているアップロード
    予定バイト数(Issue #202フォローアップ)。`status="uploading"`への遷移でのみ渡される想定で、
    以降 `update_progress()` が報告する転送済みバイト数と組み合わせてフロント側が実進捗バー・
    残り時間を計算する(`apps/web/src/hooks/jobProgressBudget.ts`)。

    reset_progress=True を渡すと progress を 0 に戻す。**フェーズを開始する書き込みでは
    必ず指定すること**(Issue #108)。progress は「現在のフェーズ内で処理が完了した時間」
    であってフェーズを跨いで意味を持たないため、status だけ先に書き換えると、次の
    `update_progress` が届くまでの数秒間「新しいフェーズ + 前のフェーズの進捗」という
    レコードがユーザーに見えてしまう。ジョブページの経過時間表示は巻き戻らないことを
    保証する作りになっており(`apps/web/src/hooks/useEstimatedProgress.ts`)、その値を
    掴むと以降の進捗が表示に反映されなくなる。status と同じ1回の更新で戻すことで、
    この窓自体を無くす。

    管理画面から緊急停止(Issue #59)されたジョブには一切書き込まない
    (`attribute_not_exists(stopRequestedAt)` を条件にする)。EC2 は
    `TerminateInstances` で即座に黙るが、自宅ワーカー(Issue #49)のコンテナは
    デーモンが claim の取り消しに気づくまで走り続けるため、その間に完走すると
    `done` と doneAt を書き、DynamoDB Streams 経由で**停止したはずのジョブの
    完了メールがユーザーへ飛ぶ**。ワーカーが「自宅かEC2か」を知る必要はなく、
    どちらも同じ拒否票を尊重するだけでよい。

    条件が崩れた場合は例外にせずログだけ残して戻る。停止済みジョブへの書き込みが
    拒否されるのは想定内の正常系であり、ここで例外を投げると録画パイプラインが
    「失敗」として後始末を走らせてしまう。

    `status="done"` かつ error/error_code を渡さない呼び出しでは、前回試行分の
    `error`/`errorCode` を明示的に消す(Issue #219)。同一jobIdへ複数回試行する
    リトライ機構(1回目が失敗して error を書いた後、2回目が成功して done になる
    経路)と組み合わさると、他の引数と同じ「Noneは触れない」ルールのままでは
    前回の失敗情報が成功後もユーザーに見え続けてしまうため、doneだけは例外的に
    クリアする。
    """
    table_name = os.environ.get("JOBS_TABLE")
    if not table_name:
        # ローカル検証等でテーブル未設定なら DynamoDB 更新はスキップする。
        print(f"[status] JOBS_TABLE 未設定のため更新スキップ: {job_id} -> {status}", flush=True)
        return
    table = _table(table_name)
    now = _now()

    expr = "SET #s = :s, updatedAt = :u"
    names = {"#s": "status"}
    values = {":s": status, ":u": now}
    if output_path is not None:
        expr += ", outputPath = :o"
        values[":o"] = output_path
    if output_path_720p is not None:
        expr += ", outputPath720p = :o720"
        values[":o720"] = output_path_720p
    if output_bytes is not None:
        expr += ", outputBytes = :ob"
        values[":ob"] = int(output_bytes)
    if output_bytes_720p is not None:
        expr += ", outputBytes720p = :ob720"
        values[":ob720"] = int(output_bytes_720p)
    if poster_image_path is not None:
        expr += ", posterImagePath = :pp"
        values[":pp"] = poster_image_path
    output_region = _env_region("OUTPUT_BUCKET_REGION")
    if output_region is not None and (
        output_path is not None or output_path_720p is not None or poster_image_path is not None
    ):
        expr += ", outputRegion = :or"
        values[":or"] = output_region
    if upload_total_bytes is not None:
        expr += ", uploadTotalBytes = :utb"
        values[":utb"] = int(upload_total_bytes)
    if error is not None:
        expr += ", #e = :e"
        names["#e"] = "error"
        values[":e"] = error
    if error_code is not None:
        expr += ", errorCode = :ec"
        values[":ec"] = error_code
    if reset_progress:
        expr += ", progress = :zero"
        values[":zero"] = 0
    if desync_detected is not None:
        expr += ", desyncDetected = :dd"
        values[":dd"] = desync_detected
    if timed_out is not None:
        expr += ", timedOut = :to"
        values[":to"] = timed_out
    if title_assets_bytes is not None:
        expr += ", titleAssetsBytes = :tab"
        values[":tab"] = int(title_assets_bytes)
        title_assets_region = _env_region("TITLE_ASSETS_BUCKET_REGION")
        if title_assets_region is not None:
            expr += ", titleAssetsRegion = :tar"
            values[":tar"] = title_assets_region
    remove_clauses = []
    if status == "done":
        # ダウンロード期限表示(ジョブ画面・完了メール)の起点。"done"への遷移は
        # ジョブの生涯で一度しか起こらないため、無条件にセットしてよい。
        expr += ", doneAt = :d"
        values[":d"] = now
        if error is None:
            names["#e"] = "error"
            remove_clauses.append("#e")
        if error_code is None:
            remove_clauses.append("errorCode")
    if remove_clauses:
        expr += " REMOVE " + ", ".join(remove_clauses)

    try:
        table.update_item(
            Key={"jobId": job_id},
            UpdateExpression=expr,
            ExpressionAttributeNames=names,
            ExpressionAttributeValues=values,
            ConditionExpression="attribute_not_exists(stopRequestedAt)",
        )
    except ClientError as err:
        if err.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
            raise
        print(
            f"[status] {job_id} -> {status} は緊急停止済みのため書き込みませんでした",
            flush=True,
        )
        return
    print(f"[status] {job_id} -> {status}", flush=True)


def record_raw_video(job_id, output_path, output_bytes):
    """S3へ置き終わった録画の生データのパスとサイズを書く(Issue #263)。

    生データのアップロードは変換と並列に進むので、終わった時点のフェーズは決まっていない。
    そのため `status` と `progress` には触れない。`update_status()` と同じく、緊急停止された
    ジョブには書き込まない。
    """
    table_name = os.environ.get("JOBS_TABLE")
    if not table_name:
        return
    expr = "SET outputPath = :o, outputBytes = :ob, rawCheckpointBytes = :ob, updatedAt = :u"
    values = {":o": output_path, ":ob": int(output_bytes), ":u": _now()}
    # パスと同じ更新でリージョンも書く(Issue #313、update_status()参照)。
    output_region = _env_region("OUTPUT_BUCKET_REGION")
    if output_region is not None:
        expr += ", outputRegion = :or"
        values[":or"] = output_region
    try:
        _table(table_name).update_item(
            Key={"jobId": job_id},
            UpdateExpression=expr,
            ExpressionAttributeValues=values,
            ConditionExpression="attribute_not_exists(stopRequestedAt)",
        )
    except ClientError as err:
        if err.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
            raise
        print(f"[status] {job_id} は緊急停止済みのため生データのパスを書き込みませんでした", flush=True)


def update_progress(job_id, progress, preview_image_path=None, *, unit="秒"):
    """status/outputPath 等には触れず、進捗(・プレビュー画像パス)だけを更新する
    軽量な更新関数。録画・変換・アップロードの各フェーズ中に10秒間隔程度の高頻度で
    呼ばれるため、毎回 update_status の全項目を触らないよう分けている。
    progress の単位はフェーズによって異なる: 録画・変換フェーズでは全体の長さに
    対する割合ではなく、現在のフェーズ内で実際に処理が完了した時間(秒)。
    アップロードフェーズ(Issue #202フォローアップ)では転送済みバイト数
    (`JobRecord.uploadTotalBytes`が分母)。呼び出し側(`worker/entrypoint.py`)が
    フェーズに応じた単位で渡す。`unit` はその単位の名前で、**ログの表記にだけ使う**
    (Issue #495。DynamoDBには書かない)。
    """
    table_name = os.environ.get("JOBS_TABLE")
    if not table_name:
        return
    table = _table(table_name)

    expr = "SET progress = :p, updatedAt = :u"
    values = {":p": progress, ":u": _now()}
    if preview_image_path is not None:
        expr += ", previewImagePath = :pi"
        values[":pi"] = preview_image_path
        # パスと同じ更新でリージョンも書く(Issue #313、update_status()参照)。
        output_region = _env_region("OUTPUT_BUCKET_REGION")
        if output_region is not None:
            expr += ", outputRegion = :or"
            values[":or"] = output_region

    table.update_item(
        Key={"jobId": job_id},
        UpdateExpression=expr,
        ExpressionAttributeValues=values,
    )
    print(f"[status] {job_id} progress -> {progress}{unit}", flush=True)
