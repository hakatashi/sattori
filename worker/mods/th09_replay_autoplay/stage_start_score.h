#pragma once

// リプレイの面の読み込みで、ゲーム内スコアが記録値に上書きされる直前の値をログに出す(Issue #524)。
//
// th09のリプレイには最終スコアが無く、あるのは各面の開始時のスコアだけ。再生時は面の読み込みで
// この値がゲーム内スコアへ書き込まれるので、上書きの前の値と記録値を比べないとずれは分からない。
// 20ms間隔の ScoreMonitor では上書きの前後を区別できないため、書き込む命令そのものをフックする。
// 判定はワーカー(recording/modlog.py の check_stage_start_scores)が行う。
// 詳しくは worker/docs/titles/th09.md。

namespace autoplay::th09 {

// 命令列が想定と違うときは何もせず false を返す。
bool InstallStageStartScoreLog();

}  // namespace autoplay::th09
