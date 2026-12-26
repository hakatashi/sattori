"""`record_thNN.py` が共有する CLI(引数定義・ロガー・録画の呼び出し)。

各タイトルのスクリプトは「`GameConfig` を組み立てる `build_config()`」だけを持ち、
コマンドライン引数の定義とその配線はすべてここにある。引数を1つ足すときに
6ファイルを編集しなくて済むようにするため(Issue #188)。
"""
import argparse
import os
import time

import pulse

from .config import with_vpatch_fps_display_fix
from .framesync import record_frame_sync


def log_with_prefix(prefix, msg):
    print(f"[{prefix} {time.strftime('%H:%M:%S')}] {msg}", flush=True)


def build_parser():
    """全タイトル共通の引数定義。**タイトルごとの差は無い**(あってはならない)。"""
    parser = argparse.ArgumentParser()
    parser.add_argument("--replay-path", required=True, help="録画対象リプレイの絶対パス(任意ファイル名)")
    parser.add_argument("--output", required=True, help="出力する mp4 のパス")
    parser.add_argument(
        "--progress-dir", default=None,
        help="進捗スクリーンショット(frame.jpg)/状態(state.json)の書き出し先。未指定なら無効(ローカル単体実行との後方互換)",
    )
    parser.add_argument(
        "--diagnostics-dir", default=None,
        help="録画を破棄した際の最終フレーム(調査用の証跡、Issue #159)の書き出し先。"
             "未指定なら無効(ローカル単体実行との後方互換)",
    )
    parser.add_argument(
        "--expected-duration-seconds", type=float, default=None,
        help="リプレイの推定再生時間(進捗率算出用の参考値、未指定なら進捗率は算出しない)",
    )
    parser.add_argument(
        "--expected-score", type=int, default=None,
        help="リプレイファイルに記録された最終スコア(画面表示値)。リプレイずれの事後検証"
             "(Issue #103)に使う。未指定なら検証をスキップする",
    )
    parser.add_argument(
        "--final-stage-score", type=int, default=None,
        help="リプレイの最終ステージのステージ記録に残るスコア(画面表示値)。ヘッダのスコアとこれの"
             "どちらかに一致すればずれ無しとみなす(`check_replay_desync()`)。この値が面の開始時の"
             "スコアであるth10以降では照合に使わない。未指定ならヘッダのみ",
    )
    parser.add_argument(
        "--desync-result-path", default=None,
        help="リプレイずれ検証の結果(JSON)の書き出し先。未指定なら書き出さない",
    )
    parser.add_argument(
        "--timeout-result-path", default=None,
        help="タイムアウト打ち切り検知結果(JSON、Issue #161)の書き出し先。未指定なら書き出さない",
    )
    parser.add_argument(
        "--cut-result-path", default=None,
        help="配信版でカットする範囲(JSON、Issue #266)の書き出し先。未指定なら書き出さない",
    )
    parser.add_argument(
        "--pulse-sink", default=None,
        help="このジョブ専用のPulseAudio null-sink名(録画開始時に作成し終了時に破棄する、Issue #48)。"
             "未指定ならプロセスIDから採番する(ローカル単体実行向け)",
    )
    return parser


def run(game_id, build_config):
    """`record_thNN.py` のエントリポイント。録画に失敗したら SystemExit(1) を送出する。

    `build_config` は pulse_sink を1つ受け取って `GameConfig` を返す呼び出し可能オブジェクト
    (各 `record_thNN.py` が定義する)。
    """
    args = build_parser().parse_args()

    def log(msg):
        log_with_prefix(f"record_{game_id}", msg)

    os.makedirs(os.path.dirname(args.output), exist_ok=True)
    if args.progress_dir:
        os.makedirs(args.progress_dir, exist_ok=True)
    if args.diagnostics_dir:
        os.makedirs(args.diagnostics_dir, exist_ok=True)

    config = with_vpatch_fps_display_fix(build_config(args.pulse_sink or pulse.local_sink_name()))
    # 音声はMOD内の仮想デバイスがファイルへ書くのでPulseAudioからは録らないが、Wineの出力先が
    # 無いと初期化で警告・遅延が出るので、ジョブ専用のsinkを作っておく(docs/decisions/0077)。
    with pulse.job_sink(config.pulse_sink, log=log):
        success = record_frame_sync(
            config, args.replay_path, args.output,
            progress_dir=args.progress_dir, expected_duration_seconds=args.expected_duration_seconds,
            diagnostics_dir=args.diagnostics_dir,
            expected_score=args.expected_score, final_stage_score=args.final_stage_score,
            desync_result_path=args.desync_result_path,
            timeout_result_path=args.timeout_result_path,
            cut_result_path=args.cut_result_path,
            log=log,
        )
    if not success:
        raise SystemExit(1)
