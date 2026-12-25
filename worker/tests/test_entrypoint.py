"""`entrypoint.py` の出力構成の決定と、チェックポイントの倍率保持のテスト。

`entrypoint.py` はモジュール読み込み時に環境変数を参照するため、import 前に
必要な環境変数を差し込む。ffmpeg/S3/DynamoDB は差し替えて実際には触らない。
"""
import importlib
import os
import sys

import pytest

REQUIRED_ENV = {
    "JOB_ID": "job-1",
    "GAME": "th20",
    "REPLAY_BUCKET": "replay-bucket",
    "REPLAY_KEY": "replays/abc.rpy",
    "OUTPUT_BUCKET": "output-bucket",
    "TITLE_ASSETS_BUCKET": "title-assets",
}


class FakeS3:
    """このテストで使う範囲だけの S3 スタブ。"""

    def __init__(self, metadata=None, head_error=None):
        self.uploads = []
        self.deleted = []
        self._metadata = metadata
        self._head_error = head_error

    def upload_file(self, path, bucket, key, ExtraArgs=None, Callback=None):  # noqa: N803 - boto3のAPI名
        self.uploads.append({"path": path, "key": key, "extra": ExtraArgs or {}})
        if Callback is not None:
            # 実boto3同様、転送済みバイト数を1回のコールバックで通知する
            # (チャンク分割の再現までは不要、コールバックが呼ばれることの検証が目的)。
            Callback(os.path.getsize(path))

    def delete_object(self, Bucket, Key):  # noqa: N803 - boto3のAPI名
        self.deleted.append(Key)

    def head_object(self, Bucket, Key):  # noqa: N803 - boto3のAPI名
        if self._head_error is not None:
            raise self._head_error
        return {"Metadata": self._metadata or {}}


@pytest.fixture
def entrypoint(monkeypatch, tmp_path):
    for key, value in REQUIRED_ENV.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("FPS_LIMIT_TARGET_HZ", raising=False)
    monkeypatch.delenv("JOBS_TABLE", raising=False)
    sys.modules.pop("entrypoint", None)
    module = importlib.import_module("entrypoint")

    # 本番の作業ディレクトリは`/app`固定なので、テストでは書ける場所へ差し替える。
    # 実ffmpeg・実S3・実DynamoDBにも触らせない。
    for name in ("OUTPUT_VIDEO", "OUTPUT_VIDEO_DELIVERY", "OUTPUT_VIDEO_RAW", "OUTPUT_POSTER"):
        path = str(tmp_path / f"{name.lower()}.mp4")
        with open(path, "wb") as f:
            f.write(b"x" * 10)
        monkeypatch.setattr(module, name, path)
    # 本番は`/app/runs/{jobId}/desync_result.json`固定(書き込み権限が無い)なので、
    # OUTPUT_VIDEO等と同じくテスト用の書ける場所へ差し替える。
    monkeypatch.setattr(module, "DESYNC_RESULT_PATH", str(tmp_path / "desync_result.json"))
    monkeypatch.setattr(module, "TIMEOUT_RESULT_PATH", str(tmp_path / "timeout_result.json"))
    monkeypatch.setattr(module, "CUT_RESULT_PATH", str(tmp_path / "cut_result.json"))
    monkeypatch.setattr(module, "update_status", lambda *a, **k: recorded_status.append((a, k)))
    monkeypatch.setattr(module, "update_progress", lambda *a, **k: None)
    monkeypatch.setattr(module, "upload_ffmpeg_upscale_log_if_present", lambda s3: None)
    monkeypatch.setattr(module, "convert_for_delivery", lambda *a, **k: None)
    # posterの切り出し(Issue #171)は実ffmpegを呼ばせない。個別のテストで
    # 上書きして失敗経路も検証する。
    monkeypatch.setattr(module, "extract_poster_frame", lambda *a, **k: True)
    recorded_status = []
    module._recorded_status = recorded_status
    yield module
    sys.modules.pop("entrypoint", None)


def status_kwargs(module, status):
    for args, kwargs in module._recorded_status:
        if args[1] == status:
            return kwargs
    raise AssertionError(f"{status} への更新が行われていません")


# --- 出力が2本になる場合(解像度が変わる等倍録画) -----------------------------


@pytest.mark.parametrize("resolution", [(640, 480), (1280, 960)])
def test_keeps_both_outputs_when_the_resolution_changes(entrypoint, monkeypatch, resolution):
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: resolution)
    converted = []
    monkeypatch.setattr(entrypoint, "convert_for_delivery", lambda *a, **k: converted.append(k))
    s3 = FakeS3()

    entrypoint.convert_and_upload(s3, 1.0, {"startSec": 3.0, "endSec": 90.0})

    # 元の解像度版も同じ変換(=同じカット)で作る。
    assert converted[0]["raw_output_path"] == entrypoint.OUTPUT_VIDEO_RAW
    assert (converted[0]["cut_start"], converted[0]["cut_end"]) == (3.0, 90.0)
    kwargs = status_kwargs(entrypoint, "done")
    assert kwargs["output_path"] == entrypoint.OUTPUT_KEY_RAW
    assert kwargs["output_path_720p"] == entrypoint.OUTPUT_KEY_DELIVERY
    assert [u["key"] for u in s3.uploads if u["key"].endswith(".mp4")] == [
        entrypoint.OUTPUT_KEY_DELIVERY, entrypoint.OUTPUT_KEY_RAW,
    ]
    # 生データはカットされていないので配信しない。役目を終えたので消す。
    assert s3.deleted == [entrypoint.OUTPUT_KEY]


def test_upload_total_includes_the_raw_output(entrypoint, monkeypatch):
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (640, 480))

    entrypoint.convert_and_upload(FakeS3(), 1.0)

    assert status_kwargs(entrypoint, "uploading")["upload_total_bytes"] == 20


# --- 出力が1本になる場合(th06nc・倍速録画) --------------------------------


def test_collapses_to_one_output_when_the_resolution_does_not_change(entrypoint, monkeypatch):
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (1280, 720))
    converted = []
    monkeypatch.setattr(entrypoint, "convert_for_delivery", lambda *a, **k: converted.append(k))
    s3 = FakeS3()

    entrypoint.convert_and_upload(s3, 1.0)

    kwargs = status_kwargs(entrypoint, "done")
    # `outputPath` が変換結果を指し、720p版は作られない(null のまま)。
    assert kwargs["output_path"] == entrypoint.OUTPUT_KEY_DELIVERY
    assert "output_path_720p" not in kwargs
    assert converted[0]["raw_output_path"] is None


def test_deletes_the_raw_checkpoint_when_it_is_no_longer_served(entrypoint, monkeypatch):
    # 消さないとジョブあたりのS3保管量が倍のまま残る(AGENTS.md §6)。
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (1280, 720))
    s3 = FakeS3()

    entrypoint.convert_and_upload(s3, 2.0)

    assert s3.deleted == [entrypoint.OUTPUT_KEY]


def test_marks_done_before_deleting_the_raw_checkpoint(entrypoint, monkeypatch):
    """順序が逆だと、削除後・status更新前に落ちたジョブが復旧不能になる。"""
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (1280, 720))
    order = []
    monkeypatch.setattr(
        entrypoint, "update_status", lambda *a, **k: order.append(f"status:{a[1]}")
    )

    class OrderedS3(FakeS3):
        def delete_object(self, Bucket, Key):  # noqa: N803
            order.append("delete")
            super().delete_object(Bucket=Bucket, Key=Key)

    entrypoint.convert_and_upload(OrderedS3(), 2.0)

    assert order.index("status:done") < order.index("delete")


def test_a_failed_delete_does_not_fail_the_finished_job(entrypoint, monkeypatch):
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (1280, 960))

    class ExplodingS3(FakeS3):
        def delete_object(self, Bucket, Key):  # noqa: N803
            raise RuntimeError("AccessDenied")

    # 例外を投げない(残ってもライフサイクルルールでいずれ消える)。
    entrypoint.convert_and_upload(ExplodingS3(), 2.0)

    assert status_kwargs(entrypoint, "done")["output_path"] == entrypoint.OUTPUT_KEY_DELIVERY


def test_transitions_to_uploading_before_uploading_the_delivery_video(entrypoint, monkeypatch):
    """変換後のアップロードは独立したフェーズとして可視化する(Issue #202)。

    ジョブページの進捗が「変換ほぼ完了」のまま止まって見える問題を防ぐため、
    convert_for_delivery完了後・upload_video呼び出し前にstatusをuploadingへ更新する。
    """
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (1280, 720))
    order = []
    monkeypatch.setattr(
        entrypoint, "update_status",
        lambda *a, **k: order.append((f"status:{a[1]}", k)),
    )

    class OrderedS3(FakeS3):
        def upload_file(self, path, bucket, key, ExtraArgs=None, Callback=None):  # noqa: N803 - boto3のAPI名
            order.append(f"upload:{key}")
            super().upload_file(path, bucket, key, ExtraArgs=ExtraArgs, Callback=Callback)

    entrypoint.convert_and_upload(OrderedS3(), 1.0)

    delivery_size = os.path.getsize(entrypoint.OUTPUT_VIDEO_DELIVERY)
    uploading_index = order.index(
        ("status:uploading", {"reset_progress": True, "upload_total_bytes": delivery_size}),
    )
    upload_index = order.index(f"upload:{entrypoint.OUTPUT_KEY_DELIVERY}")
    assert uploading_index < upload_index


def test_reports_delivery_upload_progress_via_update_progress(entrypoint, monkeypatch):
    """配信版動画の転送済みバイト数をupdate_progress経由でDynamoDBへ反映する。

    フロント側の実進捗バー・残り時間推定(Issue #202フォローアップ、
    apps/web/src/hooks/jobProgressBudget.ts)の入力になる。
    """
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (640, 480))
    reported = []
    monkeypatch.setattr(
        entrypoint, "update_progress",
        lambda job_id, progress, unit="秒": reported.append((job_id, progress, unit)),
    )

    entrypoint.convert_and_upload(FakeS3(), 1.0)

    delivery_size = os.path.getsize(entrypoint.OUTPUT_VIDEO_DELIVERY)
    assert (entrypoint.JOB_ID, delivery_size, "バイト") in reported


def test_restarts_the_progress_counter_before_converting(entrypoint, monkeypatch):
    """変換フェーズの進捗は0から数え直す(Issue #108)。

    録画から続けて来た場合は converting への遷移が既に戻しているが、生動画
    チェックポイントからの再開ではその遷移自体が起きないため、ここでも戻す必要がある。
    progress だけを単独で戻すと status との整合が一瞬崩れるので、status を伴う更新にする。
    """
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (640, 480))

    entrypoint.convert_and_upload(FakeS3(), 1.0)

    first_args, first_kwargs = entrypoint._recorded_status[0]
    assert first_args[1] == "converting"
    assert first_kwargs["reset_progress"] is True


# --- poster画像の生成・アップロード(Issue #171) -----------------------------


def test_uploads_the_poster_and_records_its_key_when_extraction_succeeds(entrypoint, monkeypatch):
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (640, 480))
    s3 = FakeS3()

    entrypoint.convert_and_upload(s3, 1.0)

    assert any(u["key"] == entrypoint.OUTPUT_KEY_POSTER for u in s3.uploads)
    kwargs = status_kwargs(entrypoint, "done")
    assert kwargs["poster_image_path"] == entrypoint.OUTPUT_KEY_POSTER


def test_does_not_upload_or_record_a_poster_when_extraction_fails(entrypoint, monkeypatch):
    # 抽出失敗はジョブ全体を失敗させない。posterは従来どおり進捗中スクリーン
    # ショット(previewImagePath)へフォールバックするだけでよい。
    monkeypatch.setattr(entrypoint, "probe_resolution", lambda path: (640, 480))
    monkeypatch.setattr(entrypoint, "extract_poster_frame", lambda *a, **k: False)
    s3 = FakeS3()

    entrypoint.convert_and_upload(s3, 1.0)

    assert not any(u["key"] == entrypoint.OUTPUT_KEY_POSTER for u in s3.uploads)
    kwargs = status_kwargs(entrypoint, "done")
    assert kwargs["poster_image_path"] is None


# --- チェックポイントに添える実時間スケール -------------------------------


def test_reads_the_time_scale_recorded_with_the_raw_checkpoint(entrypoint):
    """**環境変数から取り直してはいけない**。

    リトライ先には `FPS_LIMIT_TARGET_HZ` が渡るとは限らない(旧低速録画のscale>1の
    チェックポイントからの再開もあり得る)。倍率を生データ自身に添えておかないと、
    速度の違う動画をそのまま配信してしまう。
    """
    s3 = FakeS3(metadata={entrypoint.TIME_SCALE_METADATA_KEY: "2.0"})

    assert entrypoint.read_checkpoint_metadata(s3)[0] == 2.0


def test_falls_back_to_normal_speed_when_the_metadata_is_missing(entrypoint):
    # このフィールド導入前のジョブ。
    assert entrypoint.read_checkpoint_metadata(FakeS3(metadata={})) == (
        1.0, {"startSec": None, "endSec": None},
    )


def test_falls_back_to_normal_speed_when_the_head_request_fails(entrypoint):
    # ここで例外にすると、変換から再開できたはずのジョブを録画からやり直させることになる。
    s3 = FakeS3(head_error=RuntimeError("throttled"))

    assert entrypoint.read_checkpoint_metadata(s3) == (1.0, {"startSec": None, "endSec": None})


# --- チェックポイントに添えるカット範囲(Issue #266) -------------------------


def test_reads_the_cut_range_recorded_with_the_raw_checkpoint(entrypoint):
    # 変換から再開した試行は録画をしないので、カット範囲を自分では決められない。
    s3 = FakeS3(metadata={
        entrypoint.TIME_SCALE_METADATA_KEY: "1.0",
        entrypoint.CUT_START_METADATA_KEY: "3.250000",
        entrypoint.CUT_END_METADATA_KEY: "90.500000",
    })

    assert entrypoint.read_checkpoint_metadata(s3) == (1.0, {"startSec": 3.25, "endSec": 90.5})


def test_cut_metadata_omits_the_side_that_is_not_cut(entrypoint):
    assert entrypoint.cut_to_metadata({"startSec": 3.25, "endSec": None}) == {
        entrypoint.CUT_START_METADATA_KEY: "3.250000",
    }


def test_reads_the_cut_result_written_by_the_recording_script(entrypoint):
    with open(entrypoint.CUT_RESULT_PATH, "w") as f:
        f.write('{"startSec": 3.5, "endSec": null}')

    assert entrypoint.read_cut_result() == {"startSec": 3.5, "endSec": None}


def test_does_not_cut_when_the_cut_result_is_missing_or_broken(entrypoint):
    assert entrypoint.read_cut_result() == {"startSec": None, "endSec": None}
    with open(entrypoint.CUT_RESULT_PATH, "w") as f:
        f.write("{broken")
    assert entrypoint.read_cut_result() == {"startSec": None, "endSec": None}


# --- 変換から再開するかの判定 ---------------------------------------------


def test_checkpoint_bucket_defaults_to_the_output_bucket(entrypoint):
    """CHECKPOINT_BUCKET を渡さない旧Launch Lambdaとの組み合わせでも従来どおり動く。"""
    assert entrypoint.CHECKPOINT_BUCKET == "output-bucket"


def test_deletes_the_raw_checkpoint_from_the_checkpoint_bucket(entrypoint, monkeypatch):
    """別リージョンから再開した場合、チェックポイントは元のバケットから消す(Issue #313)。"""
    monkeypatch.setattr(entrypoint, "CHECKPOINT_BUCKET", "output-bucket-eun1")
    deleted = []

    class RecordingS3(FakeS3):
        def delete_object(self, Bucket, Key):  # noqa: N803 - boto3のAPI名
            deleted.append((Bucket, Key))

    entrypoint.delete_raw_checkpoint(RecordingS3())

    assert deleted == [("output-bucket-eun1", "videos/job-1.mp4")]


def test_resumes_when_the_raw_checkpoint_is_actually_in_s3(entrypoint):
    assert entrypoint.raw_checkpoint_exists(FakeS3()) is True


def test_does_not_resume_when_the_raw_checkpoint_is_gone(entrypoint):
    """完了済みジョブのリトライで落ちないこと。

    出力が1本のジョブでは `outputPath` が変換結果を指し生データは削除されるので、
    ジョブレコード側を見て「再開できる」と判断すると、存在しない生データを取りに
    行って `done` を `failed` へ書き換えてしまう。実体の有無で判定する。
    """
    s3 = FakeS3(head_error=RuntimeError("NoSuchKey"))

    assert entrypoint.raw_checkpoint_exists(s3) is False


class FakeThread:
    """`InterruptionWatcher` / `TaskHeartbeat` の差し替え。"""

    def __init__(self, *args, **kwargs):
        pass

    def start(self):
        pass

    def stop(self):
        pass


@pytest.fixture
def main_calls(entrypoint, monkeypatch, tmp_path):
    """`main()` を実S3・実スレッド無しで走らせ、どの経路を通ったかを記録する。"""
    calls = []
    monkeypatch.setattr(entrypoint, "WORK_DIR", str(tmp_path / "work"))
    clients = []

    def fake_client(name, **kwargs):
        client = FakeS3()
        client.region = kwargs.get("region_name")
        clients.append(client)
        return client

    monkeypatch.setattr(entrypoint, "boto3", type("B", (), {"client": staticmethod(fake_client)}))
    monkeypatch.setattr(entrypoint, "InterruptionWatcher", FakeThread)
    monkeypatch.setattr(entrypoint, "TaskHeartbeat", FakeThread)
    monkeypatch.setattr(entrypoint, "notify_task_result", lambda ok, **k: calls.append(f"notify:{ok}"))
    def fake_record(s3, *, title_assets_s3=None, replay_s3=None):
        calls.append(f"record:{s3.region}:{title_assets_s3.region}:{replay_s3.region}")
        return 1.0, {"startSec": 3.0, "endSec": None}

    monkeypatch.setattr(entrypoint, "record", fake_record)
    monkeypatch.setattr(
        entrypoint, "download_checkpoint_video", lambda s3: calls.append(f"download:{s3.region}"),
    )
    monkeypatch.setattr(
        entrypoint, "convert_and_upload",
        lambda s3, scale, cut, *, checkpoint_s3: calls.append(
            f"convert:{scale}:{cut['startSec']}:{s3.region}:{checkpoint_s3.region}",
        ),
    )
    return calls


def test_main_skips_everything_when_the_job_is_already_done(entrypoint, monkeypatch, main_calls):
    """完了済みジョブの重複実行(コンテナは完走したがハートビートが途切れた場合)。

    録画をやり直しても同じものが出来るだけで、実時間を数十分捨て完了メールを
    二重に飛ばす分だけ悪い。
    """
    monkeypatch.setattr(entrypoint, "get_job", lambda job_id: {"status": "done"})
    monkeypatch.setattr(entrypoint, "raw_checkpoint_exists", lambda s3: False)

    entrypoint.main()

    assert main_calls == ["notify:True"]


def test_main_records_from_scratch_when_the_checkpoint_is_gone(entrypoint, monkeypatch, main_calls):
    # 完了していない(=やり直す価値がある)ジョブで、生データだけが無い場合。
    monkeypatch.setattr(entrypoint, "get_job", lambda job_id: {"status": "converting"})
    monkeypatch.setattr(entrypoint, "raw_checkpoint_exists", lambda s3: False)

    entrypoint.main()

    assert main_calls == ["record:None:None:None", "convert:1.0:3.0:None:None", "notify:True"]


def test_main_resumes_from_the_checkpoint_with_its_recorded_time_scale(
    entrypoint, monkeypatch, main_calls,
):
    monkeypatch.setattr(entrypoint, "get_job", lambda job_id: {"status": "converting"})
    monkeypatch.setattr(entrypoint, "raw_checkpoint_exists", lambda s3: True)
    monkeypatch.setattr(
        entrypoint, "read_checkpoint_metadata", lambda s3: (2.0, {"startSec": 1.5, "endSec": 60.0}),
    )

    entrypoint.main()

    assert main_calls == ["download:None", "convert:2.0:1.5:None:None", "notify:True"]


def test_main_uses_the_bucket_regions_given_by_the_launcher(entrypoint, monkeypatch, main_calls):
    """フォールバック先(Issue #313)で動くとき、出力とタイトル資産はそのリージョンのクライアントで、
    リプレイは一次リージョン(AWS_REGION)のクライアントで扱う。"""
    monkeypatch.setattr(entrypoint, "OUTPUT_BUCKET_REGION", "eu-north-1")
    monkeypatch.setattr(entrypoint, "TITLE_ASSETS_BUCKET_REGION", "eu-north-1")
    monkeypatch.setattr(entrypoint, "CHECKPOINT_BUCKET_REGION", "eu-south-2")
    monkeypatch.setattr(entrypoint, "get_job", lambda job_id: {"status": "converting"})
    monkeypatch.setattr(entrypoint, "raw_checkpoint_exists", lambda s3: False)

    entrypoint.main()

    assert main_calls == [
        "record:eu-north-1:eu-north-1:None",
        "convert:1.0:3.0:eu-north-1:eu-south-2",
        "notify:True",
    ]


def test_main_resumes_from_a_checkpoint_in_another_region(entrypoint, monkeypatch, main_calls):
    """前回の試行が別リージョンに置いたチェックポイントは、そのリージョンのクライアントで読む。"""
    monkeypatch.setattr(entrypoint, "OUTPUT_BUCKET_REGION", "eu-south-2")
    monkeypatch.setattr(entrypoint, "CHECKPOINT_BUCKET_REGION", "eu-north-1")
    monkeypatch.setattr(entrypoint, "get_job", lambda job_id: {"status": "converting"})
    seen = []
    monkeypatch.setattr(
        entrypoint, "raw_checkpoint_exists", lambda s3: seen.append(s3.region) or True,
    )
    monkeypatch.setattr(entrypoint, "read_checkpoint_metadata", lambda s3: (1.0, {"startSec": None, "endSec": None}))

    entrypoint.main()

    assert seen == ["eu-north-1"]
    assert main_calls == ["download:eu-north-1", "convert:1.0:None:eu-south-2:eu-north-1", "notify:True"]


def test_upload_video_attaches_metadata_when_given(entrypoint):
    s3 = FakeS3()

    entrypoint.upload_video(
        s3, entrypoint.OUTPUT_VIDEO, "videos/job-1.mp4", metadata={"sattori-time-scale": "2.0"},
    )

    assert s3.uploads[0]["extra"]["Metadata"] == {"sattori-time-scale": "2.0"}
    assert s3.uploads[0]["extra"]["ContentType"] == "video/mp4"


def test_upload_video_throttles_progress_callbacks_but_always_reports_the_final_chunk(entrypoint):
    """boto3のCallbackはチャンク単位(既定8MiB)で呼ばれるため、DynamoDBへの書き込み
    頻度を抑えるために時間ベースで間引く(Issue #202フォローアップ)。ただし最終チャンクは
    間引かず必ず報告する——呼び出し側が100%到達を確実に観測できるようにするため。
    """

    class ChunkedS3(FakeS3):
        def upload_file(self, path, bucket, key, ExtraArgs=None, Callback=None):  # noqa: N803
            self.uploads.append({"path": path, "key": key, "extra": ExtraArgs or {}})
            total = os.path.getsize(path)
            chunk = total // 4
            # 4チャンクに分けて立て続けに呼ぶ(間引きの時間窓内に収まる)。
            for _ in range(3):
                Callback(chunk)
            Callback(total - chunk * 3)

    reported = []
    entrypoint.upload_video(
        ChunkedS3(), entrypoint.OUTPUT_VIDEO, "videos/job-1.mp4",
        on_progress=lambda transferred: reported.append(transferred),
    )

    total = os.path.getsize(entrypoint.OUTPUT_VIDEO)
    chunk = total // 4
    # 直近の報告が無い状態からの1回目は間引かれない(convert.pyのon_progress報告と同じ挙動、
    # last_reportedの初期値0.0により初回は必ず経過時間が閾値を超えて扱われるため)。
    # 続く2回は間引かれ、最終チャンクは間引き条件に関わらず必ず報告される。
    assert reported == [chunk, total]


# --- リプレイずれ検証結果の読み取り(Issue #103) -----------------------------


def test_read_desync_result_returns_none_when_file_missing(entrypoint):
    assert entrypoint.read_desync_result() is None


def test_read_desync_result_returns_true(entrypoint):
    with open(entrypoint.DESYNC_RESULT_PATH, "w") as f:
        f.write('{"desyncDetected": true}')

    assert entrypoint.read_desync_result() is True


def test_read_desync_result_returns_false(entrypoint):
    with open(entrypoint.DESYNC_RESULT_PATH, "w") as f:
        f.write('{"desyncDetected": false}')

    assert entrypoint.read_desync_result() is False


def test_read_desync_result_returns_none_when_not_verified(entrypoint):
    # 検証できなかった場合(MODログ取得失敗・期待スコア未取得)はnull。
    with open(entrypoint.DESYNC_RESULT_PATH, "w") as f:
        f.write('{"desyncDetected": null}')

    assert entrypoint.read_desync_result() is None


def test_read_desync_result_returns_none_on_corrupt_json(entrypoint):
    # 読み取り失敗はジョブ全体を失敗させず、未検証扱いに倒す。
    with open(entrypoint.DESYNC_RESULT_PATH, "w") as f:
        f.write("not json")

    assert entrypoint.read_desync_result() is None


# --- タイムアウト打ち切り検知結果の読み取り(Issue #161) ---------------------


def test_read_timeout_result_returns_none_when_file_missing(entrypoint):
    assert entrypoint.read_timeout_result() is None


def test_read_timeout_result_returns_true(entrypoint):
    with open(entrypoint.TIMEOUT_RESULT_PATH, "w") as f:
        f.write('{"timedOut": true}')

    assert entrypoint.read_timeout_result() is True


def test_read_timeout_result_returns_false(entrypoint):
    with open(entrypoint.TIMEOUT_RESULT_PATH, "w") as f:
        f.write('{"timedOut": false}')

    assert entrypoint.read_timeout_result() is False


def test_read_timeout_result_returns_none_on_corrupt_json(entrypoint):
    with open(entrypoint.TIMEOUT_RESULT_PATH, "w") as f:
        f.write("not json")

    assert entrypoint.read_timeout_result() is None
