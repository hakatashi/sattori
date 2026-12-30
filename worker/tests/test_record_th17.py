import record_th17


def test_build_config_uses_th17_canonical_slot_and_paths():
    config = record_th17.build_config("sattori_job_test")

    assert config.game_id == "th17"
    assert config.game_exe == "th17_score_uncap.exe"
    assert config.hook_dll == "th17_hook.dll"
    # MOD(th17_replay_autoplay/dllmain.cpp)はユーザータブの先頭スロットを選ぶ固定
    # シーケンスのため、この名前で配置する必要がある(worker/docs/titles/th17.md)。
    assert config.canonical_slot == "th17_ud0000.rpy"
    assert config.injector_path.endswith("mods/common/build/injector.exe")
    assert config.hook_dll_path.endswith("mods/th17_replay_autoplay/build/th17_hook.dll")


def test_build_config_requests_a_larger_xvfb_screen():
    # th17はth14〜th16・th20と同じ960p相当の内部描画解像度(1280x960ウィンドウ)。
    config = record_th17.build_config("sattori_job_test")

    assert config.xvfb_screen == "1400x1100x24"


def test_build_config_reads_cfg_and_replay_from_the_appdata_profile():
    # th17はcfg/リプレイを%APPDATA%/ShanghaiAlice/th17/から読む(Issue #85)。
    config = record_th17.build_config("sattori_job_test")

    assert config.uses_appdata_profile is True
    assert config.cfg_filename == "th17.cfg"


def test_build_config_does_not_use_vpatch_or_thprac():
    config = record_th17.build_config("sattori_job_test")

    assert config.extra_dlls == ()
    assert config.thprac_exe is None


def test_build_config_excludes_the_post_replay_menu_rect():
    config = record_th17.build_config("sattori_job_test")

    assert config.still_detect_exclude_rect == [(81, 350, 470, 800)]


def test_build_config_uses_a_display_number_not_shared_with_other_titles():
    """同一ホストで並列録画しても映像が混ざらないよう、タイトルごとに固定する。"""
    import importlib

    others = ("th06", "th06c", "th06nc", "th07", "th08", "th09", "th10", "th11", "th12", "th13",
              "th14", "th15", "th16", "th18", "th20", "th128")
    displays = {
        importlib.import_module(f"record_{game}").build_config("sattori_job_test").display
        for game in others
    }
    assert record_th17.build_config("sattori_job_test").display not in displays


def test_build_config_detects_the_replay_list_screen_for_spell_practice_timeouts():
    """耐久で時間切れにしたスペルプラクティスは一覧画面へ戻る
    (docs/reports/2026-11-24-spell-practice-timeout-end-detection.md、th17もth13・th14・th16・th20と同じ)。"""
    config = record_th17.build_config("sattori_job_test")

    assert config.replay_list_detect is True
    assert config.replay_list_exclude_rows == (19, 26)
    assert config.replay_list_mad_threshold is None
    assert config.replay_list_template_path.endswith("assets/replay_end_templates/th17_replay_list.png")


def test_build_config_process_name_fits_in_proc_comm():
    """`pgrep -x`は15バイトで切れた`/proc/PID/comm`と比べるので、実行ファイル名をそのまま渡すと見つからない。"""
    config = record_th17.build_config("sattori_job_test")

    assert config.process_name == config.game_exe[:15]
