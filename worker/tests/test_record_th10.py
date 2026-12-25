import record_th10
from recording.replay_fixup import fix_th10_resaved_frame_counts


def test_build_config_fixes_resaved_replays():
    # 複数回保存されたリプレイは、フレーム数を直さないと面の切り替わりでずれる(Issue #487)。
    assert record_th10.build_config("sattori_job_test").replay_fixup is fix_th10_resaved_frame_counts
