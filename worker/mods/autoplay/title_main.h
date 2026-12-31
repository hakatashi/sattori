#pragma once
#include <windows.h>

#include <span>

#include "autoplay/menu_script.h"
#include "monitor/score_monitor.h"

// 32bitタイトル(th06〜th20、th128)の自動再生MODの共通部(Issue #394)。
//
// どのタイトルの `dllmain.cpp` も同じ流れだった:
//   LogInit → InitRuntimeConfig → 入力フック → (文字フィルタ) → フレーム同期 →
//   DirectSoundフック → ScoreMonitor → AutoPlayThread
//   (ウィンドウの安定待ち → 入力フックの有効化待ち → タイトル画面の待ち → メニュー操作)。
// タイトルごとの違いは `TitleSpec` という宣言に出し、流れは `autoplay::TitleDllMain` が持つ。
// 各タイトルの `dllmain.cpp` は `TitleSpec` を書いて `DEFINE_TITLE(spec)` するだけにする。
//
// **共通部にタイトルの分岐を足さないこと**。
// DXライブラリ系の th06c・th06nc は起動の流れ(起動ダイアログ・WaitForStableWindow の種類・
// 入力ポーリングの待ち)が違うので `TitleSpec` を使わず、メニュー操作だけ
// `autoplay/menu_script.h` を共有する。

namespace autoplay {

// メニュー操作のキーを注入する経路。どちらも input/dinput の DirectInput フックを入れる
// (経路の判別はタイトルごとに実機で確かめてある。titles/thNN.md)。
enum class InputPath {
    // IDirectInputDevice8::GetDeviceState の注入(PressKey、DIKスキャンコード)。th06〜th10・th12〜th15・th128
    kDInput,
    // GetKeyboardState の IAT フックの注入(PressVKey、仮想キー)。th11・th18・th20
    kKeyboardState,
};

struct TitleSpec {
    // タイトルID。ログのファイル名(`<name>_autoplay.log`)と `sequence complete` 行に使う
    const char* name;

    InputPath input = InputPath::kDInput;

    // --- メニュー操作 ---
    // タイトル画面の待ち(MenuSleep の時間)。タイトルのロゴ演出中に送った入力は無視されるので、
    // 短くしてよいかはタイトルごとに実機で確かめること
    DWORD titleWaitMs = 0;
    // 最初の Step の番号(th10 だけ 0。ワーカーは `Step N:` の最後の行しか見ない)
    int firstStep = 1;
    std::span<const MenuStep> menu;

    // --- フック(組み込む順に並べてある) ---
    // 文字の縮小フィルタ(texture/d3dx_filter、th10・th11・th12・th128・th13)
    int (*textFilter)() = nullptr;
    // フレーム同期(present/capture/*_readback)のバックエンドと stepDiv。
    // FRAME_SYNC_PIPE 未設定なら false を返して何もしない
    bool (*installFrameSync)(int stepDiv) = nullptr;
    int frameSyncStepDiv = 0;

    // --- スコア監視(monitor/score_monitor、リプレイずれの事後検知) ---
    ScoreMonitorConfig scoreMonitor;
};

// DllMain の本体。DLL_PROCESS_ATTACH で上の流れのフックを入れ、AutoPlayThread を起動する。
// spec は DLL の寿命の間ずっと参照するので static にすること(DEFINE_TITLE が保証する)。
BOOL TitleDllMain(const TitleSpec& spec, HINSTANCE hinst, DWORD reason);

}  // namespace autoplay

#define DEFINE_TITLE(spec)                                                    \
    BOOL WINAPI DllMain(HINSTANCE hinst, DWORD reason, LPVOID) {              \
        return ::autoplay::TitleDllMain(spec, hinst, reason);                 \
    }
