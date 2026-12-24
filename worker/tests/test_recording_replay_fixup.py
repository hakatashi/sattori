"""th10の複数回保存されたリプレイのフレーム数の補正(Issue #487)。

実物のリプレイは `packages/replay-parser` のフィクスチャを使う。期待値(`saveCount`・面ごとの
フレーム数)も同じ場所の `*.expected.json` から読み、パーサーと判定が食い違わないようにする。
"""
import json
import struct
from pathlib import Path

import pytest

from recording import replay_fixup

FIXTURES = Path(__file__).resolve().parents[2] / "packages/replay-parser/test-fixtures/th10"
NAMES = sorted(p.stem for p in FIXTURES.glob("*.rpy"))


def load(name):
    expected = json.loads((FIXTURES / f"{name}.expected.json").read_text())
    return (FIXTURES / f"{name}.rpy").read_bytes(), expected


SAVE_COUNTS = {name: load(name)[1]["saveCount"] for name in NAMES}
RESAVED = {name: count for name, count in SAVE_COUNTS.items() if count > 1}
NORMAL = [name for name in NAMES if name not in RESAVED]


def stages_of(data):
    return replay_fixup._read_stages(replay_fixup.decode_body(data))


def with_frame_counts(data, change):
    """面ごとのフレーム数を `change(面の番号, フレーム数)` に書き換えたリプレイを作る。"""
    body = replay_fixup.decode_body(data)
    for i, (offset, frame_count, _) in enumerate(replay_fixup._read_stages(body)):
        struct.pack_into("<I", body, offset + 4, change(i, frame_count))
    return replay_fixup._replace_body(data, body)


def test_fixtures_cover_both_kinds():
    assert set(RESAVED.values()) == {2, 4}
    assert NORMAL


@pytest.mark.parametrize(("name", "save_count"), SAVE_COUNTS.items())
def test_save_count_agrees_with_the_parser(name, save_count):
    assert replay_fixup._save_count(stages_of(load(name)[0])) == save_count


@pytest.mark.parametrize("name", NORMAL)
def test_normal_replays_are_returned_untouched(name):
    data, _ = load(name)

    assert replay_fixup.fix_th10_resaved_frame_counts(data, log=lambda _m: None) is data


@pytest.mark.parametrize(("name", "save_count"), RESAVED.items())
def test_resaved_replays_get_real_frame_counts_and_nothing_else(name, save_count):
    data, expected = load(name)
    logs = []

    fixed = replay_fixup.fix_th10_resaved_frame_counts(data, log=logs.append)

    before, after = replay_fixup.decode_body(data), replay_fixup.decode_body(fixed)
    frame_counts = [frame_count for _, frame_count, _ in replay_fixup._read_stages(after)]
    assert frame_counts == [split["frameCount"] for split in expected["splits"]]
    for offset, frame_count, _ in replay_fixup._read_stages(before):
        assert struct.unpack_from("<I", after, offset + 4)[0] * save_count == frame_count
        after[offset + 4:offset + 8] = before[offset + 4:offset + 8]
    assert after == before
    # 本文の後ろ(USERセクション)と、サイズ・位置以外のヘッダは元のまま。
    old_user, = struct.unpack_from("<I", data, 12)
    new_user, = struct.unpack_from("<I", fixed, 12)
    assert fixed[new_user:] == data[old_user:]
    assert (fixed[:12], fixed[16:28], fixed[32:36]) == (data[:12], data[16:28], data[32:36])
    assert any(f"{save_count}回保存" in line for line in logs)
    # 直したものをもう一度通しても変わらない。
    assert replay_fixup.fix_th10_resaved_frame_counts(fixed, log=lambda _m: None) is fixed


@pytest.mark.parametrize("change", [
    pytest.param(lambda i, n: n + 1, id="整数倍でない"),
    pytest.param(lambda i, n: n * (i + 1), id="面によって倍率が違う"),
    pytest.param(lambda i, n: 0, id="0フレーム"),
])
def test_ambiguous_frame_counts_are_left_alone(change):
    data = with_frame_counts(load("th10_02")[0], change)

    assert replay_fixup.fix_th10_resaved_frame_counts(data, log=lambda _m: None) is data


@pytest.mark.parametrize("data", [
    pytest.param(b"", id="空"),
    pytest.param(b"t10r" + b"\xff" * 60, id="サイズが不正"),
    pytest.param(load("th10_05")[0][:1000], id="途中で切れている"),
    pytest.param(load("th10_05")[0][:36] + bytes(200000), id="本文が壊れている"),
])
def test_unreadable_replays_are_left_alone(data):
    logs = []

    assert replay_fixup.fix_th10_resaved_frame_counts(data, log=logs.append) is data
    assert any("WARNING" in line for line in logs)


@pytest.mark.parametrize("length", [0, 1, 31, 33, 127, 128, 159, 161, 1023, 1025, 1281, 5001])
def test_obfuscation_round_trips_for_any_length(length):
    data = bytearray(i * 7 % 256 for i in range(length))

    for xor_pass in replay_fixup._XOR_PASSES:
        assert replay_fixup._deobfuscate(replay_fixup._obfuscate(data, *xor_pass), *xor_pass) == data


def test_compress_round_trips_across_the_dictionary_boundary():
    # 辞書(8KB)を何周もする長さで、終端と区別できない位置0x1fffの一致を避けられること。
    body = bytearray(bytes(range(251)) * 100 + b"\x00" * 9000 + bytes(range(251)) * 100)

    assert replay_fixup._decompress(replay_fixup._compress(body), len(body)) == body
