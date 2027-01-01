"""MODログの契約(`mods/core/log_contract.h`)をワーカー側の読み取りで確かめる(Issue #393・#388)。

`mods/tests/log_contract_golden.txt` は、MODの書式で整形した行のゴールデン。MOD側の
`mods/tests/test_log_contract.cpp`(`make -C worker/mods test`)が同じ書式で各行を再現できることを、
このテストがワーカーの正規表現・部分一致で、ワーカーが使う行を読めることを確かめる。どちらかの
書式を変えると片方が落ちる。
"""
import re
from pathlib import Path

from recording import modlog

MODS_TESTS = Path(__file__).resolve().parents[1] / "mods" / "tests"
GOLDEN_LINES = (MODS_TESTS / "log_contract_golden.txt").read_text().splitlines()


def _golden(prefix):
    lines = [line for line in GOLDEN_LINES if prefix in line]
    assert len(lines) == 1, prefix
    return lines[0]


def _write_log(tmp_path, lines):
    path = tmp_path / "th12_autoplay.log"
    path.write_text("".join(line + "\n" for line in lines))
    return path


def test_every_golden_line_has_log_line_prefix():
    assert len(GOLDEN_LINES) == 8
    for line in GOLDEN_LINES:
        assert modlog._LOG_LINE_TIME_RE.match(line), line


def test_step_and_sequence_complete_lines():
    step = _golden("Step ")
    assert modlog.MENU_STEP_LOG_RE.search(step)
    assert modlog.SEQUENCE_COMPLETE_LOG in _golden("sequence complete")


def test_score_monitor_line():
    m = modlog.SCORE_MONITOR_RE.search(_golden("ScoreMonitor"))
    assert m
    assert [int(g) for g in m.groups()] == [3122125, 7, 2, 345, 1763700000123]


def test_read_verified_scores_reads_golden_line(tmp_path):
    log = _write_log(tmp_path, GOLDEN_LINES)
    assert modlog.read_verified_scores(str(log), "th12") == [31221250]


def test_read_stage_start_scores_reads_golden_line(tmp_path):
    log = _write_log(tmp_path, GOLDEN_LINES)
    assert modlog.read_stage_start_scores(str(log), "th09") == [(1, 8, 2646580, 2646580)]


def test_frame_sync_contract_lines():
    m_start = re.search(
        r"FrameSync: capture start width=(\d+) height=(\d+) d3dfmt=(\d+) pix_fmt=(\S+) multisample=(\d+)",
        _golden("FrameSync: capture start"),
    )
    assert m_start
    assert m_start.groups() == ("640", "480", "21", "bgr0", "0")

    m_unth = re.search(r"FrameSync: unthrottled=(\d+) at frame=(\d+)", _golden("FrameSync: unthrottled"))
    assert m_unth
    assert m_unth.groups() == ("1", "420")

    m_stop = re.search(
        r"FrameSync: capture stopped frames_written=(\d+) present_count=(\d+) "
        r"frames_with_live_threads=(\d+) throttle_while_threads=(\d+)",
        _golden("FrameSync: capture stopped"),
    )
    assert m_stop
    assert m_stop.groups() == ("3600", "3601", "12", "0")


def test_frame_sync_lines_are_read_by_the_framesync_helpers(tmp_path):
    """`recording/framesync.py`が使う`modlog`の読み取りが、MODの書式(ゴールデン)を読める(Issue #389)。"""
    log = str(_write_log(tmp_path, GOLDEN_LINES))
    assert modlog.FRAME_SYNC_CAPTURE_START_LOG in _golden("FrameSync: capture start")
    assert modlog.FRAME_SYNC_CAPTURE_STOPPED_LOG in _golden("FrameSync: capture stopped")
    assert modlog.read_frame_sync_capture_start(log) == (640, 480, "bgr0")
    assert modlog.read_frame_sync_unthrottled_frame(log) == 420
    assert modlog.read_frame_sync_frames_written(log) == 3600
    assert modlog.read_frame_sync_capture_start(str(tmp_path / "missing.log")) is None
