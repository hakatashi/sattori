"""`record_thNN.py`が共有するCLI: ジョブ専用sinkの寿命と終了コード。"""
import pytest

import pulse
from recording import cli
from recording_helpers import make_config


@pytest.fixture
def run_cli(monkeypatch, tmp_path):
    events = []
    monkeypatch.setattr(pulse, "create_null_sink", lambda name, log=print: events.append(("create", name)) or "42")
    monkeypatch.setattr(pulse, "unload_module", lambda module_id, log=print: events.append(("unload", module_id)))
    monkeypatch.setattr("sys.argv", [
        "record_th06.py", "--replay-path", "/r.rpy", "--output", str(tmp_path / "out" / "video.mp4"),
        "--pulse-sink", "sattori_job_abc", "--expected-score", "123",
    ])

    def run(success):
        def record(config, replay_path, output_path, **kwargs):
            events.append(("record", config, kwargs))
            return success

        monkeypatch.setattr(cli, "record_frame_sync", record)
        cli.run("th06", lambda pulse_sink: make_config(
            pulse_sink=pulse_sink, extra_dlls=("vpatch_th06.dll",)))

    return run, events


def test_records_inside_a_job_specific_sink(run_cli):
    run, events = run_cli
    run(True)
    # 録音には使わないが、Wineの出力先として要る(docs/decisions/0077)。
    assert [e[0] for e in events] == ["create", "record", "unload"]
    assert events[0][1] == "sattori_job_abc"
    _, config, kwargs = events[1]
    assert config.pulse_sink == "sattori_job_abc"
    assert ("Option", "CalcFPS", "0") in config.vpatch_ini_overrides
    assert kwargs["expected_score"] == 123


def test_exits_with_1_and_removes_the_sink_when_recording_fails(run_cli):
    run, events = run_cli
    with pytest.raises(SystemExit) as err:
        run(False)
    assert err.value.code == 1
    assert events[-1] == ("unload", "42")
