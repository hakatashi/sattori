import pytest

import record_th06nc


def test_build_config_defaults_to_720p(monkeypatch):
    monkeypatch.delenv("TH06NC_RESOLUTION", raising=False)

    config = record_th06nc.build_config("sattori_job_test")

    assert config.game_id == "th06nc"
    assert config.game_exe == "th06nc.exe"
    assert config.hook_dll == "th06nc_hook.dll"
    assert config.canonical_slot == "th6_01.rpy"
    # th06nc.exeはPE32+(x86-64)のため64bit injectorを使う(th06cと同じ)。
    assert config.injector == "injector64.exe"
    assert config.injector_path.endswith("mods/common/build/injector64.exe")
    assert config.hook_dll_path.endswith("mods/th06nc_replay_autoplay/build/th06nc_hook.dll")
    assert ("STEAM_GAME_LANGUAGE", "japanese") in config.extra_env
    assert len(config.extra_instance_files) == 1
    src, dest = config.extra_instance_files[0]
    assert src.endswith("th06.env.720p")
    assert dest == "th06.env"
    # 720p基準の除外矩形はそのまま(スケールなし)。
    assert config.still_detect_exclude_rect == [(0, 0, 352, 720), (934, 0, 1280, 720)]
    # 終了検知はリプレイ一覧画面のテンプレート照合(Issue #453)。右側のサクヤの立ち絵だけを見る。
    assert config.end_template_rect == (880, 0, 1280, 720)


def test_build_config_switches_to_1080p_when_requested(monkeypatch):
    monkeypatch.setenv("TH06NC_RESOLUTION", "1080p")

    config = record_th06nc.build_config("sattori_job_test")

    src, dest = config.extra_instance_files[0]
    assert src.endswith("th06.env.1080p")
    assert dest == "th06.env"
    # 1280x720 -> 1920x1080は1.5倍。
    assert config.still_detect_exclude_rect == [(0, 0, 528, 1080), (1401, 0, 1920, 1080)]
    assert config.end_template_rect == (1320, 0, 1920, 1080)


def test_build_config_falls_back_to_720p_for_unknown_resolution(monkeypatch):
    monkeypatch.setenv("TH06NC_RESOLUTION", "4k")

    config = record_th06nc.build_config("sattori_job_test")

    src, _dest = config.extra_instance_files[0]
    assert src.endswith("th06.env.720p")


def test_build_config_renders_with_builtin_wined3d_and_bc7_decoding():
    """wined3dのビルトイン+BC7展開(touhou-recorder reports/96・97)。"""

    config = record_th06nc.build_config("sattori_job_test")

    assert config.dxvk_dll_overrides == "d3d11,dxgi,d3d10core=b"
    env = dict(config.extra_env)
    assert env["D3D11_DECODE_BC7"] == "1"
    assert int(env["LP_NUM_THREADS"]) >= 1


@pytest.mark.parametrize("language", [
    "english", "schinese", "tchinese", "koreana", "french", "german",
    "spanish", "latam", "russian", "brazilian", "italian",
])
def test_build_config_passes_requested_language_to_the_steam_stub(monkeypatch, language):
    monkeypatch.setenv("TH06NC_LANGUAGE", language)

    config = record_th06nc.build_config("sattori_job_test")

    assert ("STEAM_GAME_LANGUAGE", language) in config.extra_env


@pytest.mark.parametrize("value", ["", "klingon", "JAPANESE", "en"])
def test_build_config_falls_back_to_japanese_for_unknown_language(monkeypatch, value):
    # Steamの言語名以外を渡すと、ゲームが未知の言語として何を表示するか不明なので日本語にする。
    monkeypatch.setenv("TH06NC_LANGUAGE", value)

    config = record_th06nc.build_config("sattori_job_test")

    assert ("STEAM_GAME_LANGUAGE", "japanese") in config.extra_env


def test_build_config_keeps_cpu_rendering_env_alongside_language(monkeypatch):
    monkeypatch.setenv("TH06NC_LANGUAGE", "french")

    config = record_th06nc.build_config("sattori_job_test")

    env = dict(config.extra_env)
    assert env["STEAM_GAME_LANGUAGE"] == "french"
    assert env["D3D11_DECODE_BC7"] == "1"


def test_languages_match_the_shared_typescript_list():
    # `packages/shared/src/th06ncLanguage.ts`の`TH06NC_LANGUAGES`(APIがワーカーへ渡す値の集合)と
    # 食い違うと、UIで選べる言語がワーカーで日本語に化ける。
    import re
    from pathlib import Path

    source = (Path(record_th06nc.__file__).resolve().parents[1]
              / "packages/shared/src/th06ncLanguage.ts").read_text(encoding="utf-8")
    body = re.search(r"TH06NC_LANGUAGES = \[(.*?)\] as const", source, re.S).group(1)
    assert set(re.findall(r'"(\w+)"', body)) == record_th06nc._LANGUAGES


def test_end_template_exists_and_the_rect_covers_only_the_language_independent_region():
    """終了検知テンプレートはリプレイ一覧画面で、照合領域は言語・リプレイに依存しない右側だけ
    (Issue #453)。画像が無いと静止のみ判定へ黙ってフォールバックし、Stage Clearの静止を
    終了と誤検知する(例外は出ないので、配置済みの環境ではここで固定する)。"""
    import os

    from recording.vision import build_end_template_mask, load_end_template

    config = record_th06nc.build_config("sattori_job_test")

    if not os.path.exists(config.end_template_path):
        pytest.skip("テンプレート画像はgitignore済み(docker build前に配置する素材。worker/README.md §8)")
    template = load_end_template(config.end_template_path)
    assert template is not None and template.shape == (120, 160)
    mask = build_end_template_mask(config.end_template_rect, 1280, 720)
    # 左端(見出し・一覧の行)は含めず、右端(サクヤ)は含める。
    assert not mask[:, :100].any()
    assert mask[:, 110:].all()
