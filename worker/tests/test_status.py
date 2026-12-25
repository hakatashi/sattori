from unittest.mock import MagicMock

import pytest
from botocore.exceptions import ClientError

import status


@pytest.fixture(autouse=True)
def reset_dynamodb_cache():
    # _table() が boto3.resource() の戻り値をモジュールグローバルにキャッシュするため、
    # テスト間でモックが漏れないようにテスト毎にリセットする。
    status._dynamodb = None
    yield
    status._dynamodb = None


def mock_dynamodb_resource(monkeypatch):
    mock_resource = MagicMock()
    monkeypatch.setattr(status.boto3, "resource", MagicMock(return_value=mock_resource))
    return mock_resource


def test_get_job_skips_without_table(monkeypatch):
    monkeypatch.delenv("JOBS_TABLE", raising=False)
    mock_resource = mock_dynamodb_resource(monkeypatch)

    assert status.get_job("job-1") is None
    mock_resource.Table.assert_not_called()


def test_get_job_returns_item(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value
    mock_table.get_item.return_value = {"Item": {"jobId": "job-1", "status": "done"}}

    result = status.get_job("job-1")

    mock_resource.Table.assert_called_once_with("jobs-table")
    mock_table.get_item.assert_called_once_with(Key={"jobId": "job-1"})
    assert result == {"jobId": "job-1", "status": "done"}


def test_get_job_returns_none_when_item_missing(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_resource.Table.return_value.get_item.return_value = {}

    assert status.get_job("job-1") is None


def test_update_status_skips_without_table(monkeypatch):
    monkeypatch.delenv("JOBS_TABLE", raising=False)
    mock_resource = mock_dynamodb_resource(monkeypatch)

    status.update_status("job-1", "recording")

    mock_resource.Table.assert_not_called()


def test_update_status_builds_minimal_update(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "recording")

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["Key"] == {"jobId": "job-1"}
    assert kwargs["UpdateExpression"] == "SET #s = :s, updatedAt = :u"
    assert kwargs["ExpressionAttributeNames"] == {"#s": "status"}
    assert kwargs["ExpressionAttributeValues"][":s"] == "recording"


def test_update_status_includes_optional_fields(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status(
        "job-1",
        "failed",
        output_path="videos/job-1.mp4",
        output_path_720p="videos/job-1_720p.mp4",
        error="録画処理中にエラーが発生しました",
    )

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":o"] == "videos/job-1.mp4"
    assert kwargs["ExpressionAttributeValues"][":o720"] == "videos/job-1_720p.mp4"
    assert kwargs["ExpressionAttributeValues"][":e"] == "録画処理中にエラーが発生しました"
    assert kwargs["ExpressionAttributeNames"]["#e"] == "error"
    assert "outputPath = :o" in kwargs["UpdateExpression"]
    assert "outputPath720p = :o720" in kwargs["UpdateExpression"]
    assert "#e = :e" in kwargs["UpdateExpression"]


def test_update_status_includes_poster_image_path(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "done", poster_image_path="videos/job-1_poster.jpg")

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":pp"] == "videos/job-1_poster.jpg"
    assert "posterImagePath = :pp" in kwargs["UpdateExpression"]


def test_update_status_records_the_output_region_with_the_paths(monkeypatch):
    # パスとリージョンを同じ更新で書く(Issue #313)。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    monkeypatch.setenv("OUTPUT_BUCKET_REGION", "eu-north-1")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "done", output_path="videos/job-1_720p.mp4")

    _, kwargs = mock_table.update_item.call_args
    assert "outputRegion = :or" in kwargs["UpdateExpression"]
    assert kwargs["ExpressionAttributeValues"][":or"] == "eu-north-1"


def test_update_status_does_not_touch_the_output_region_without_paths(monkeypatch):
    # パスを書かない更新(statusだけの遷移)でリージョンだけ書き換えると、前の試行が別リージョンに
    # 書いたパスと食い違う。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    monkeypatch.setenv("OUTPUT_BUCKET_REGION", "eu-north-1")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "uploading", upload_total_bytes=10)

    _, kwargs = mock_table.update_item.call_args
    assert "outputRegion" not in kwargs["UpdateExpression"]


def test_update_status_omits_the_output_region_when_the_launcher_did_not_pass_it(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    monkeypatch.delenv("OUTPUT_BUCKET_REGION", raising=False)
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "done", output_path="videos/job-1_720p.mp4")

    _, kwargs = mock_table.update_item.call_args
    assert "outputRegion" not in kwargs["UpdateExpression"]


def test_update_status_records_the_title_assets_region(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    monkeypatch.setenv("TITLE_ASSETS_BUCKET_REGION", "eu-north-1")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "recording", title_assets_bytes=123)

    _, kwargs = mock_table.update_item.call_args
    assert "titleAssetsRegion = :tar" in kwargs["UpdateExpression"]
    assert kwargs["ExpressionAttributeValues"][":tar"] == "eu-north-1"


def test_update_progress_records_the_output_region_with_the_preview(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    monkeypatch.setenv("OUTPUT_BUCKET_REGION", "eu-north-1")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_progress("job-1", 10, preview_image_path="progress/job-1/1.jpg")

    _, kwargs = mock_table.update_item.call_args
    assert "outputRegion = :or" in kwargs["UpdateExpression"]
    assert kwargs["ExpressionAttributeValues"][":or"] == "eu-north-1"


def test_update_status_omits_poster_image_path_when_not_extracted(monkeypatch):
    # poster抽出に失敗した場合、呼び出し側はこの引数自体を渡さない
    # (他のNone許容引数と同じく「このフィールドには触れない」)。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "done", output_path="videos/job-1.mp4")

    _, kwargs = mock_table.update_item.call_args
    assert ":pp" not in kwargs["ExpressionAttributeValues"]
    assert "posterImagePath" not in kwargs["UpdateExpression"]


def test_update_status_includes_upload_total_bytes(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "uploading", reset_progress=True, upload_total_bytes=123456)

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":utb"] == 123456
    assert "uploadTotalBytes = :utb" in kwargs["UpdateExpression"]


def test_update_status_omits_upload_total_bytes_by_default(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "done")

    _, kwargs = mock_table.update_item.call_args
    assert ":utb" not in kwargs["ExpressionAttributeValues"]
    assert "uploadTotalBytes" not in kwargs["UpdateExpression"]


def test_update_status_includes_desync_detected(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "converting", desync_detected=True)

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":dd"] is True
    assert "desyncDetected = :dd" in kwargs["UpdateExpression"]


def test_update_status_omits_desync_detected_when_not_verified(monkeypatch):
    # Noneは「検証できなかった」場合の既定であり、この引数を渡さない呼び出しでは
    # 他のオプション引数と同じく属性に一切触れない(JobRecord側のデフォルトnullのまま)。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "converting")

    _, kwargs = mock_table.update_item.call_args
    assert ":dd" not in kwargs["ExpressionAttributeValues"]
    assert "desyncDetected" not in kwargs["UpdateExpression"]


def test_update_status_includes_timed_out(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "converting", timed_out=True)

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":to"] is True
    assert "timedOut = :to" in kwargs["UpdateExpression"]


def test_update_status_omits_timed_out_when_not_passed(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "converting")

    _, kwargs = mock_table.update_item.call_args
    assert ":to" not in kwargs["ExpressionAttributeValues"]
    assert "timedOut" not in kwargs["UpdateExpression"]


def test_update_status_includes_error_code(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status(
        "job-1",
        "failed",
        error="録画処理中にエラーが発生しました",
        error_code="recording_failed",
    )

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":ec"] == "recording_failed"
    assert "errorCode = :ec" in kwargs["UpdateExpression"]


def test_update_status_omits_error_code_by_default(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "failed", error="録画処理中にエラーが発生しました")

    _, kwargs = mock_table.update_item.call_args
    assert ":ec" not in kwargs["ExpressionAttributeValues"]
    assert "errorCode" not in kwargs["UpdateExpression"]


def test_update_status_refuses_stopped_jobs(monkeypatch):
    # 管理画面からの緊急停止(Issue #59)はワーカーより長生きする拒否票として働く。
    # これが無いと、自宅ワーカー(Issue #49)が claim の取り消しに気づく前に完走した
    # コンテナが done を書き、停止したはずのジョブの完了メールがユーザーへ飛ぶ。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "recording")

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ConditionExpression"] == "attribute_not_exists(stopRequestedAt)"


def test_update_status_swallows_conditional_check_failure(monkeypatch):
    # 停止済みジョブへの書き込みが弾かれるのは想定内の正常系。ここで例外を投げると
    # 録画パイプラインが「失敗」として後始末を走らせてしまう。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_resource.Table.return_value.update_item.side_effect = ClientError(
        {"Error": {"Code": "ConditionalCheckFailedException", "Message": "stopped"}},
        "UpdateItem",
    )

    status.update_status("job-1", "done", output_path="videos/job-1.mp4")


def test_update_status_reraises_other_client_errors(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_resource.Table.return_value.update_item.side_effect = ClientError(
        {"Error": {"Code": "ProvisionedThroughputExceededException", "Message": "slow down"}},
        "UpdateItem",
    )

    with pytest.raises(ClientError):
        status.update_status("job-1", "recording")


def test_update_status_sets_done_at_only_for_done(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status(
        "job-1",
        "done",
        output_path="videos/job-1.mp4",
        output_path_720p="videos/job-1_720p.mp4",
    )

    _, kwargs = mock_table.update_item.call_args
    assert "doneAt = :d" in kwargs["UpdateExpression"]
    assert kwargs["ExpressionAttributeValues"][":d"] == kwargs["ExpressionAttributeValues"][":u"]


def test_update_status_omits_done_at_for_other_statuses(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "converting", output_path="videos/job-1.mp4")

    _, kwargs = mock_table.update_item.call_args
    assert "doneAt" not in kwargs["UpdateExpression"]
    assert ":d" not in kwargs["ExpressionAttributeValues"]


def test_update_status_resets_progress_when_requested(monkeypatch):
    # フェーズを開始する書き込みは progress も同じ更新で 0 に戻す(Issue #108)。
    # 別々に書くと、その間だけ「新しいフェーズ + 前のフェーズの進捗」がユーザーに見える。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "converting", reset_progress=True)

    _, kwargs = mock_table.update_item.call_args
    assert "progress = :zero" in kwargs["UpdateExpression"]
    assert kwargs["ExpressionAttributeValues"][":zero"] == 0


def test_update_status_keeps_progress_by_default(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "done", output_path="videos/job-1.mp4")

    _, kwargs = mock_table.update_item.call_args
    assert "progress" not in kwargs["UpdateExpression"]


def test_update_status_clears_error_fields_on_done_by_default(monkeypatch):
    # リトライで1回目が失敗しerror/errorCodeを書いた後、2回目が成功してdoneに
    # なる経路(Issue #219)。error/error_codeを渡さないdoneへの遷移は、前回の
    # 失敗情報を明示的に消す。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "done", output_path="videos/job-1.mp4")

    _, kwargs = mock_table.update_item.call_args
    assert "REMOVE" in kwargs["UpdateExpression"]
    assert "#e" in kwargs["UpdateExpression"].split("REMOVE")[1]
    assert "errorCode" in kwargs["UpdateExpression"].split("REMOVE")[1]
    assert kwargs["ExpressionAttributeNames"]["#e"] == "error"


def test_update_status_keeps_error_fields_on_done_when_provided(monkeypatch):
    # doneへの遷移でerror/error_codeを明示的に渡した場合は、そのままSETされる
    # (REMOVEはしない)。現状の呼び出しにはこのパターンは無いが、将来doneでも
    # 警告的なerror文言を残したい呼び出しが出てきた場合の取り違え防止。
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status(
        "job-1",
        "done",
        output_path="videos/job-1.mp4",
        error="部分的な警告",
        error_code="partial_warning",
    )

    _, kwargs = mock_table.update_item.call_args
    assert "REMOVE" not in kwargs["UpdateExpression"]
    assert kwargs["ExpressionAttributeValues"][":e"] == "部分的な警告"
    assert kwargs["ExpressionAttributeValues"][":ec"] == "partial_warning"


def test_update_status_does_not_touch_error_fields_for_non_done_status(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "converting")

    _, kwargs = mock_table.update_item.call_args
    assert "REMOVE" not in kwargs["UpdateExpression"]


def test_update_progress_skips_without_table(monkeypatch):
    monkeypatch.delenv("JOBS_TABLE", raising=False)
    mock_resource = mock_dynamodb_resource(monkeypatch)

    status.update_progress("job-1", 50)

    mock_resource.Table.assert_not_called()


def test_update_progress_without_preview_image(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_progress("job-1", 30)

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":p"] == 30
    assert ":pi" not in kwargs["ExpressionAttributeValues"]


def test_update_progress_with_preview_image(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_progress("job-1", 42, preview_image_path="progress/job-1/1.jpg")

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":p"] == 42
    assert kwargs["ExpressionAttributeValues"][":pi"] == "progress/job-1/1.jpg"
    assert "previewImagePath = :pi" in kwargs["UpdateExpression"]


def test_update_status_includes_transfer_bytes(monkeypatch):
    """リージョン間転送料の推定用のバイト数(Issue #296)。"""
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status(
        "job-1", "converting", title_assets_bytes=700,
    )

    _, kwargs = mock_table.update_item.call_args
    assert kwargs["ExpressionAttributeValues"][":tab"] == 700
    assert "titleAssetsBytes = :tab" in kwargs["UpdateExpression"]


def test_update_status_omits_transfer_bytes_by_default(monkeypatch):
    monkeypatch.setenv("JOBS_TABLE", "jobs-table")
    mock_resource = mock_dynamodb_resource(monkeypatch)
    mock_table = mock_resource.Table.return_value

    status.update_status("job-1", "recording")

    _, kwargs = mock_table.update_item.call_args
    assert "titleAssetsBytes" not in kwargs["UpdateExpression"]


def test_update_progress_logs_the_unit_given_by_the_caller(monkeypatch, capsys):
    """アップロード中のprogressはバイト数なので、ログに「秒」と出してはいけない(Issue #495)。"""
    monkeypatch.setenv("JOBS_TABLE", "jobs")
    mock_dynamodb_resource(monkeypatch)

    status.update_progress("job-1", 120)
    status.update_progress("job-1", 1048576, unit="バイト")

    out = capsys.readouterr().out
    assert "progress -> 120秒" in out
    assert "progress -> 1048576バイト" in out


def test_record_raw_video_does_not_touch_status_or_progress(monkeypatch):
    """変換と並列に書かれるので、フェーズを巻き戻してはいけない(Issue #263)。"""
    monkeypatch.setenv("JOBS_TABLE", "jobs")
    monkeypatch.setenv("OUTPUT_BUCKET_REGION", "eu-south-2")
    table = mock_dynamodb_resource(monkeypatch).Table.return_value

    status.record_raw_video("job-1", "videos/job-1.mp4", 900)

    _, kwargs = table.update_item.call_args
    assert "status" not in kwargs["UpdateExpression"]
    assert "progress" not in kwargs["UpdateExpression"]
    assert "rawCheckpointBytes = :ob" in kwargs["UpdateExpression"]
    values = kwargs["ExpressionAttributeValues"]
    assert (values[":o"], values[":ob"], values[":or"]) == ("videos/job-1.mp4", 900, "eu-south-2")
    assert kwargs["ConditionExpression"] == "attribute_not_exists(stopRequestedAt)"
