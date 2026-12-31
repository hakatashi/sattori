#!/usr/bin/env python3
"""th18(東方虹龍洞)リプレイのヘッドレス録画エントリポイント(Sattori ワーカー)。

**th18 固有の設計判断と踏んだ地雷は [`docs/titles/th18.md`](docs/titles/th18.md) にある。
下の `GameConfig` を触る前に必ず読むこと。** 録画パイプライン本体は `recording/`
パッケージ、コマンドライン引数は `recording/cli.py` にあり、このファイルには
th18 でしか成り立たない値だけを置く。
"""
from recording import cli
from recording.config import GameConfig


def build_config(pulse_sink):
    return GameConfig.for_game(
        "th18", pulse_sink,
        # 同一ホストでの並列録画で映像が混ざらないよう、タイトルごとに固定する
        # (他タイトルは:95〜:108を使用済み)。
        display=":109",
        # スコアのカンスト(99億9999万9990点)を解除するパッチを当てた実行ファイル
        # (scripts/build-th18-score-uncap.pyで無印から作る)。スコアアタックのリプレイはこの版で記録された
        # ものが多く、無印のth18.exeでは再生時にスコアが頭打ちになる。
        game_exe="th18_score_uncap.exe",
        # Linuxの`/proc/PID/comm`は15バイトで切れるので、`pgrep -x`に渡す名前もそこまでにする
        # (th17と同じ事情。config.pyの`process_name`)。
        process_name="th18_score_unca",
        # th13〜th17と同じユーザータブ方式(MODは常に1番目のユーザーリプレイを選ぶ)。
        canonical_slot="th18_ud0000.rpy",
        # 1280x960ウィンドウ + ウィンドウ装飾分の余白(th14〜th17・th20と同じ内部描画解像度)。
        xvfb_screen="1400x1100x24",
        # th18はcfg/リプレイを%APPDATA%/ShanghaiAlice/th18/から読む(th13〜th17と同じ)。
        uses_appdata_profile=True,
        # 終了検知は画面静止検知。リプレイ終了後のメニューの明滅をこの矩形で静止判定から除外する
        # (1280x960のウィンドウ座標系)。
        still_detect_exclude_rect=[(70, 242, 389, 604)],
        # スペルプラクティスを耐久で時間切れにしたリプレイは一覧画面へ戻る(th13・th14・th16・th17・th20と同じ)。
        # 一覧画面のテンプレート照合を2本目の終了条件にする(先頭行=プレイヤー名・日付は除く)。
        replay_list_detect=True,
        replay_list_exclude_rows=(19, 26),
        # ゲーム本体に、リプレイ再生でカードの効果が巻き戻ってずれる不具合がある。thpracが常時直している
        # (docs/titles/th18.md)。ゲーム起動直後にアタッチする(`recording.process.attach_thprac()`)。
        thprac_exe="thprac.v2.3.1.1.exe",
    )


if __name__ == "__main__":
    cli.run("th18", build_config)
