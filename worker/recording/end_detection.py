"""終了検知の回数・秒数の定数と、照合に使う参照画像・マスクの組み立て。

判定のループは `recording/framesync.py`、画素比較そのものの閾値は `recording/vision.py` にある。
連続回数は `POLL_INTERVAL_SEC` との積で意味が決まるので、閾値とは分けてここに置いている。
**秒数はどれも動画の秒**(フレーム番号 / 60)で、実時間ではない。
"""
from dataclasses import dataclass

from .vision import (
    END_TEMPLATE_MAD_THRESHOLD,
    build_end_template_mask,
    build_replay_list_mask,
    build_still_mask,
)

# 画面を調べる間隔。
POLL_INTERVAL_SEC = 2.0
# リプレイの再生を始めてから終了検知を始めるまでの猶予。
POST_START_GRACE_SEC = 15.0
STILL_CONSECUTIVE_REQUIRED = 8  # 8 * POLL_INTERVAL_SEC = 16秒

# テンプレート照合そのものの説明と閾値は `recording/vision.py` にある。
END_TEMPLATE_CONSECUTIVE_REQUIRED = 2  # 2 * POLL_INTERVAL_SEC = 4秒。
                                       # 動画圧縮ノイズ等による単発の偶然一致を弾くため連続一致を
                                       # 要求する(reports/34)

# end_templateを使うゲームは終了判定そのものに画面静止を使わない(recording/vision.py)ため、
# デシンク・非再生等で本編が完全に固まった場合にこれを検知する手段が無く、録画の上限まで
# 打ち切られない。画面が完全に静止したまま5分続いたらタイムアウトと同様に打ち切る
# (docs/decisions/0039)。会話シーン等で誤検知した stutter probe の教訓(docs/decisions/0038)を
# 踏まえ、STILL_CONSECUTIVE_REQUIRED(16秒)よりはるかに長い連続静止を要求することで、
# 通常のリプレイ内容(会話イベント等)では届かない値にしてある。
FREEZE_CONSECUTIVE_REQUIRED = 150  # 150 * POLL_INTERVAL_SEC = 300秒(5分)


@dataclass
class EndDetection:
    """終了検知に使う参照画像とマスク。

    **画面の大きさが分かってから、ffmpegを起動する前に組み立てること**。マスクの
    組み立ては純粋な計算だが、ここで例外を出した場合に録画プロセスが起動済みだと
    後片付けの対象から漏れて ffmpeg が取り残される。
    """

    template: object  # load_end_template()の戻り値。Noneなら画面静止のみ判定へフォールバック
    template_mask: object
    template_mad_threshold: float
    still_mask: object
    # 2本目の終了条件(リプレイ一覧画面の照合)。Noneなら使わない。
    replay_list_template: object = None
    replay_list_mask: object = None
    replay_list_mad_threshold: float = END_TEMPLATE_MAD_THRESHOLD


def build_end_detection(config, end_template, width, height, replay_list_template=None):
    """`width`x`height`の画面に対する終了検知の参照画像とマスクを組み立てる。"""
    return EndDetection(
        template=end_template,
        still_mask=build_still_mask(config.still_detect_exclude_rect, width, height),
        template_mask=build_end_template_mask(config.end_template_rect, width, height),
        template_mad_threshold=(
            config.end_template_mad_threshold or END_TEMPLATE_MAD_THRESHOLD),
        replay_list_template=replay_list_template,
        replay_list_mask=build_replay_list_mask(config.replay_list_exclude_rows),
        replay_list_mad_threshold=(
            config.replay_list_mad_threshold or END_TEMPLATE_MAD_THRESHOLD),
    )
