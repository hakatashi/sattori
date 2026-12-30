#pragma once

// リプレイの最後の面が終わるところで、記録時と同じクリアボーナスをスコアへ足す。
//
// ゲーム本体は再生時だけこの加算をしないので、クリアしたリプレイの最終スコアは記録より少し低くなる。
// thprac(th18_score_uncap_replay_factor、0x44480d)も同じ加算をするが、そのままでは2つ困る:
//   - 加算のあと、thprac自身のカンスト解除が無効だと9,999,999,990点へ切り詰める
//   - スペルプラクティスのリプレイにも、記録に無い面クリア分を足す
// そこで0x44480dへ来る2つの分岐を自前の処理へ向け、thpracがフックする命令を通らないようにする。
// 詳しくは worker/docs/titles/th18.md。

namespace autoplay::th18 {

// 命令列が想定と違うときは何もせず false を返す。
bool InstallReplayClearBonus();

}  // namespace autoplay::th18
