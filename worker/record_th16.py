#!/usr/bin/env python3
"""th16(東方天空璋)リプレイのヘッドレス録画エントリポイント(Sattori ワーカー)。

**th16 固有の設計判断と踏んだ地雷は [`docs/titles/th16.md`](docs/titles/th16.md) にある。
下の `GameConfig` を触る前に必ず読むこと。** 録画パイプライン本体は `recording/`
パッケージ、コマンドライン引数は `recording/cli.py` にあり、このファイルには
th16 でしか成り立たない値だけを置く。

録画の段はCPUのフレーム同期のみで、GPUの段は持たない(GPUインスタンスでの録画は未検証)。
"""
from recording import cli
from recording.config import GameConfig


def build_config(pulse_sink):
    return GameConfig.for_game(
        "th16", pulse_sink,
        # 同一ホストでの並列録画で映像が混ざらないよう、タイトルごとに固定する
        # (他タイトルは:95〜:106を使用済み)。
        display=":107",
        # th13〜th15と同じユーザータブ方式(MODは常に1番目のユーザーリプレイを選ぶ)。
        canonical_slot="th16_ud0000.rpy",
        # 1280x960ウィンドウ + ウィンドウ装飾分の余白(th14・th15・th20と同じ内部描画解像度)。
        xvfb_screen="1400x1100x24",
        # th16はcfg/リプレイを%APPDATA%/ShanghaiAlice/th16/から読む(th13〜th15と同じ)。
        uses_appdata_profile=True,
        # 終了検知は画面静止検知。リプレイ終了後のメニューの明滅をこの矩形で静止判定から除外する
        # (1280x960のウィンドウ座標系、th15と同じ領域)。
        still_detect_exclude_rect=[(81, 350, 470, 800)],
        # スペルプラクティスを耐久で時間切れにしたリプレイは一覧画面へ戻る(th13・th14・th20と同じ)。
        # 一覧画面は花びらが舞うので画面静止は成立したりしなかったりする。一覧画面のテンプレート照合を
        # 2本目の終了条件にする(先頭行=プレイヤー名・日付は除く)。
        replay_list_detect=True,
        replay_list_exclude_rows=(19, 26),
    )


if __name__ == "__main__":
    cli.run("th16", build_config)
