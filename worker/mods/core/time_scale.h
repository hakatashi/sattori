#pragma once
#include <windows.h>

// メニュー自動操作の待ち。
//
// 各タイトルのメニュー操作は「キーを押してから画面遷移アニメーションが終わるまで」を待つ。
// アニメーションはゲーム内時間(フレーム)で進むので、フレーム同期ではハンドラ(frame_sync::SleepMs)が
// Present の回数で数える。ハンドラが無ければ(フレーム同期が無効なら)ただの Sleep() になる。
//
// **ウィンドウ出現・フック有効化の待ちのような、実時間で進む処理のタイムアウトには使わないこと**。

namespace autoplay::time_scale {

// メニュー操作の待ちを差し替えるハンドラ(フレーム同期時はフレーム数基準に切り替え)。
using MenuSleepHandler = void (*)(unsigned long baseMs);
void SetMenuSleepHandler(MenuSleepHandler handler);

// メニュー操作の待ち。
void MenuSleep(unsigned long baseMs);

}  // namespace autoplay::time_scale
