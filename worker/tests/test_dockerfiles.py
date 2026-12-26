"""ワーカーイメージにフレーム同期の経路が入ること(Issue #389)。

th10で、新しいモジュールをDockerfileのCOPYへ足し忘れた前例がある。フレーム同期の
モジュールは`recording/`の中にあり、そのディレクトリごとCOPYされるので、`recording/`をCOPY
していること・個別に除外していないことを確かめる。
"""
from pathlib import Path

WORKER = Path(__file__).resolve().parents[1]


def test_dockerfile_copies_the_recording_package():
    lines = (WORKER / "Dockerfile").read_text().splitlines()
    assert "COPY recording/ /app/recording/" in lines
    assert (WORKER / "recording" / "framesync.py").exists()


def test_dockerfile_copies_every_top_level_module():
    """COPYはファイルを列挙しているので、モジュールを足して書き忘れるとimportで全ジョブが落ちる。"""
    copied = {
        word for line in (WORKER / "Dockerfile").read_text().splitlines()
        if line.startswith("COPY ") and line.endswith(" /app/") for word in line.split()
    }
    modules = {path.name for path in WORKER.glob("*.py")}
    assert modules - copied == set()


def test_dockerignore_does_not_exclude_the_recording_package():
    path = WORKER / ".dockerignore"
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        assert not line.startswith("recording"), line
        assert "framesync" not in line, line
