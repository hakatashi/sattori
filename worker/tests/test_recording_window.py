"""ゲームウィンドウの出現の検出。"""
import pytest

from recording import window


def _stub_run(monkeypatch, window_ids, infos):
    def fake_run(cmd, **kwargs):
        if cmd[:2] == ["xdotool", "search"]:
            stdout = "\n".join(window_ids)
        else:
            assert cmd[:2] == ["xwininfo", "-id"]
            stdout = infos[cmd[2]]
        return type("Completed", (), {"stdout": stdout})()

    monkeypatch.setattr(window.subprocess, "run", fake_run)


def _info(state, width, height):
    return f"  Width: {width}\n  Height: {height}\n  Map State: {state}\n"


def test_finds_a_visible_window_among_hidden_ones(monkeypatch):
    _stub_run(monkeypatch, ["1", "2"], {
        "1": _info("IsUnMapped", 640, 480), "2": _info("IsViewable", 640, 480)})
    assert window.has_visible_window({}, 123) is True


@pytest.mark.parametrize("infos", [
    {},
    {"1": _info("IsUnMapped", 640, 480)},
    {"1": _info("IsViewable", 1, 1)},  # Wineの補助ウィンドウ
])
def test_no_visible_window(monkeypatch, infos):
    _stub_run(monkeypatch, list(infos), infos)
    assert window.has_visible_window({}, 123) is False
