"""ゲームの起動と、起動・録画に失敗したときの診断ログの出力。"""
import glob
import os
import subprocess
import time

from .instance import build_injector_cmd, ensure_xvfb, prepare_instance
from .process import find_live_game_pid


# wine.log(injectorのstdout/stderr、launch_game()参照)にWineが未処理例外を検知した
# 際に出す文字列(Issue #267)。実機再現実験で確認した2パターンいずれにも含まれる:
#   - ゲームプロセスごと消滅する型: "err:seh:NtRaiseException Unhandled exception
#     code c0000005 flags 0 addr 0x..."
#   - AeDebug設定によりwinedbgのクラッシュダイアログが出たままプロセスは生存し続ける型:
#     "wine: Unhandled page fault on write access to ... starting debugger..."
# どちらも「デシンク・正常なリプレイ終了」では出現しない(実機再現実験で確認済み、
# docs/reports/2026-09-19-th15-wine-crash-detection-verification.md)。
#
# この検知が要る理由: 理論尺比(録画時間/リプレイ推定時間)による異常検知は、
# デシンク(回復不能・ユーザーも織り込み済みの東方シリーズ共通の問題)と縮退するため
# 使えない。デシンクをリトライしても直らない上、途中までの動画には価値がある。
# プロセス生存監視・プロセスstate監視・winedbg出現監視は上記2パターンの一方しか
# 検知できないことを実機再現実験で確認しており、wine.logのこの文字列だけが両方を
# 網羅的に検知できる。
WINE_UNHANDLED_EXCEPTION_MARKER = "Unhandled"


def log_failure_diagnostics(config, log):
    """起動失敗時・ウィンドウ検出失敗時の診断のため、wine.log / mod.log / DXVK log の末尾を出力する。"""
    wine_log = f"{config.instance_dir}/wine.log"
    if os.path.exists(wine_log):
        try:
            with open(wine_log, "r", errors="replace") as f:
                content = f.read()
            if content.strip():
                log(f"--- wine.log (末尾2000文字) ---\n{content[-2000:]}")
        except Exception:
            pass

    if os.path.exists(config.log_path):
        try:
            with open(config.log_path, "r", errors="replace") as f:
                content = f.read()
            if content.strip():
                log(f"--- mod.log (末尾2000文字) ---\n{content[-2000:]}")
        except Exception:
            pass

    # DXVK ログ (th06nc_d3d11.log, th06nc_dxgi.log 等)
    for dxvk_log in glob.glob(f"{config.instance_dir}/*_d3d11.log") + glob.glob(f"{config.instance_dir}/*_dxgi.log"):
        try:
            with open(dxvk_log, "r", errors="replace") as f:
                content = f.read()
            if content.strip():
                log(f"--- {os.path.basename(dxvk_log)} (末尾2000文字) ---\n{content[-2000:]}")
        except Exception:
            pass


def launch_game(config, env, replay_path, log):
    """Xvfb と instance を用意し、injector 経由でゲームを起動して PID を返す。

    検出できなければ None(後片付けは呼び出し側が行う)。
    """
    ensure_xvfb(config, env, log=log)
    prepare_instance(config, replay_path, log=log)

    injector_cmd = build_injector_cmd(config)
    log(f"injector を起動します: {' '.join(injector_cmd)}")
    wine_log_path = f"{config.instance_dir}/wine.log"
    # 子プロセスがFDを引き継ぐので、親の側は起動したらすぐ閉じてよい。
    with open(wine_log_path, "wb") as wine_log_file:
        subprocess.Popen(
            injector_cmd,
            cwd=config.instance_dir, env=env,
            stdout=wine_log_file, stderr=subprocess.STDOUT,
        )

    game_pid = None
    t0 = time.time()
    while time.time() - t0 < 20:
        game_pid = find_live_game_pid(config.process_name)
        if game_pid:
            break
        time.sleep(0.1)
    if not game_pid:
        log(f"ERROR: {config.process_name} プロセスが検出できませんでした")
        return None
    log(f"game_pid={game_pid} ({time.time()-t0:.1f}s)")
    return game_pid
