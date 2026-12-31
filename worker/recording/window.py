"""ゲームウィンドウの検出。

録画そのものはウィンドウの位置に依存しない。thprac(th18・th20・th128)をアタッチする前に、ウィンドウの
出現を待つためだけに使う(`framesync._attach_thprac_after_window()`)。
"""
import subprocess


def has_visible_window(env, pid):
    """`pid`のプロセスが、100x100より大きい可視のウィンドウを持っているか。"""
    window_ids = subprocess.run(
        ["xdotool", "search", "--pid", str(pid)], env=env, capture_output=True, text=True
    ).stdout.split()
    for window_id in window_ids:
        info = subprocess.run(
            ["xwininfo", "-id", window_id], env=env, capture_output=True, text=True).stdout
        if "IsViewable" not in info:
            continue
        size = {}
        for line in info.splitlines():
            name, _, value = line.strip().partition(":")
            if name in ("Width", "Height"):
                size[name] = int(value)
        if size.get("Width", 0) > 100 and size.get("Height", 0) > 100:
            return True
    return False
