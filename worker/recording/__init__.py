"""全タイトル共通の録画パイプライン(Sattori ワーカー)。

タイトル固有の差分(実行ファイル名・MOD DLL 名・WINEPREFIX 等)は `GameConfig` に
まとめ、Xvfb 起動・録画・終了検知といった手続き自体は本パッケージに集約する
(`record_thNN.py` はどれも `GameConfig` を組み立てて `recording.cli.run()` へ渡すだけの
薄いシムになる)。録画の方式と前提は `framesync` の docstring にある。

モジュール構成(責務ごとに分割してある、Issue #201):

  config         GameConfig とその既定値の導出
  instance       Xvfb・instance ディレクトリ・注入コマンドの準備
  launch         ゲームの起動と、失敗時の診断ログ
  process        ゲームプロセスの探索・thprac のアタッチ・Wine の後片付け
  window         ウィンドウの出現の検出(thprac のアタッチ前)
  replay_fixup   録画前のリプレイの補正
  modlog         MOD が書き出すログの読み取り(マーカー待ち・スコア照合)
  vision         画素比較
  end_detection  終了検知の回数・秒数と参照画像
  cut            配信版でカットする範囲
  artifacts      別プロセスへファイル経由で渡す成果物の書き出し
  framesync      録画の本体(フレーム同期キャプチャ)と合否判定
  cli            record_thNN.py が共有する CLI

ジョブごとに専用のPulseAudio null-sink(`GameConfig.pulse_sink`)を作る。作成・破棄は
`cli.run()` が `pulse.job_sink()` で行い、Wine側の出力先は `GameConfig.build_env()` が渡す
`PULSE_SINK` で固定する(Issue #48)。
"""
from .cli import log_with_prefix, run
from .config import GameConfig

__all__ = ["GameConfig", "log_with_prefix", "run"]
