#!/usr/bin/env python3
"""th15(東方紺珠伝)リプレイのヘッドレス録画エントリポイント(Sattori ワーカー)。

**th15 固有の設計判断と踏んだ地雷は [`docs/titles/th15.md`](docs/titles/th15.md) にある。
下の `GameConfig` を触る前に必ず読むこと。** 録画パイプライン本体は `recording/`
パッケージ、コマンドライン引数は `recording/cli.py` にあり、このファイルには
th15 でしか成り立たない値だけを置く。

他タイトルと同じXvfb+wined3d+llvmpipeで描画する。Extraステージの高負荷演出区間は60fpsに
届かないが(touhou-recorder reports/82)、フレーム同期なので録画には影響しない。
"""
from recording import cli
from recording.config import GameConfig


def build_config(pulse_sink):
    return GameConfig.for_game(
        "th15", pulse_sink,
        # 同一ホストでの並列録画で映像が混ざらないよう、タイトルごとに固定する。
        display=":104",
        canonical_slot="th15_ud0000.rpy",
        # 1280x960ウィンドウ + ウィンドウ装飾分の余白(th20と同じ内部描画解像度)。
        xvfb_screen="1400x1100x24",
        # th125以降の仕様。cfg/リプレイは%APPDATA%配下から読まれる。
        uses_appdata_profile=True,
        # リプレイ終了後のメニュー(「再生終了/ゲームを終了/もう一度再生する」)の
        # テキスト全体を静止判定から除外する(1280x960のウィンドウ座標系、reports/82)。
        still_detect_exclude_rect=[(81, 350, 470, 800)],
    )


if __name__ == "__main__":
    cli.run("th15", build_config)
