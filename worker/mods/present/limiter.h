#pragma once

// Present の60fpsの上限。present/bus.h のハンドラとして Present の前で待ち、間隔を1/60秒以上に保つ。
//
// フレーム同期(present/capture/frame_sync)が、上限を解除していない区間(ゲームの起動〜メニュー操作の
// 完了、録画の停止後)で使う。メニュー操作は別スレッドがフレーム数を数えながらキーを送るので、
// ゲームが上限なしに進むと操作が追いつかない。解除中は frame_sync が kThrottle を落とすので何もしない。

namespace autoplay {

// Present バスへハンドラを登録する(アダプタの組み込みは各バックエンドが行う)。
void InstallFpsLimiterHandlers();

} // namespace autoplay
