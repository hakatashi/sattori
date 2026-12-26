"""配信版から落とすリプレイ再生区間外のカット範囲(Issue #266)。

録画にはMODのメニュー自動操作と、リプレイ終了を確定させるまでの静止画面(選択画面)が
含まれる。リプレイを動画にするという目的からは不要なので、配信用変換(`convert.py`)で
落とす。ここではその範囲を**生動画(`video.mp4`)の時間軸の秒数**で決め、
`entrypoint.py`へファイル経由で渡す(`artifacts.write_cut_result()`)。

動画はMODが書いたフレームだけでできていて先頭が0秒なので、開始・終了とも**フレーム番号
(動画の秒)**で決まる。決められなかった側はNoneにし、変換側はそちらをカットしない
(録画自体は失敗させない)。
"""
from .modlog import find_frame_sync_replay_start_frame

# リプレイの再生を確定するキーを押す何秒前から残すか(動画の秒)。
REPLAY_START_LEAD_SEC = 1.0
# 開始より手前に終了が来る・極端に短い、といった明らかにおかしい範囲では終了側を捨てる。
MIN_CUT_DURATION_SEC = 1.0


def compute_frame_sync_cut_range(config, content_end_sec, *, log=print):
    """カット範囲 `{"startSec": float|None, "endSec": float|None}` を返す(モジュール docstring)。

    - **開始**: MODのログから求めたリプレイ再生確定のフレーム(`modlog.find_frame_sync_replay_start_frame()`)の
      `REPLAY_START_LEAD_SEC`秒前。リプレイ選択画面に出るプレイヤー名・日時・スコアを動画に残すため。
    - **終了**: `content_end_sec`(終了検知の連続一致が始まった動画上の秒、`framesync._monitor_until_end()`)。
    """
    cut = {"startSec": None, "endSec": None}
    start_frame = find_frame_sync_replay_start_frame(config.log_path)
    if start_frame is None:
        log("WARNING: MODログからリプレイ再生確定のフレームを求められないため、配信版の先頭は映像の先頭からにします")
    else:
        cut["startSec"] = max(0.0, start_frame / 60.0 - REPLAY_START_LEAD_SEC)
    if content_end_sec is not None:
        start_sec = cut["startSec"] or 0.0
        if content_end_sec - start_sec < MIN_CUT_DURATION_SEC:
            log(f"WARNING: カット終了位置({content_end_sec:.3f}s)が開始位置({start_sec:.3f}s)に近すぎるため、"
                "末尾はカットしません")
        else:
            cut["endSec"] = content_end_sec
    log(f"配信版のカット範囲(動画の時間軸): start={cut['startSec']} end={cut['endSec']} "
        f"(リプレイ再生確定のフレーム={start_frame})")
    return cut
