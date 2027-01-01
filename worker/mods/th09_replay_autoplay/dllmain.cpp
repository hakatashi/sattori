// th09 (東方花映塚 / Phantasmagoria of Flower View, TH09) replay auto-play MOD.
//
// Injects into th09.exe and, after the title screen finishes loading,
// automatically navigates: MainMenu -> Replay -> (switch to user-replay tab)
// -> (1st replay file) -> (confirm playback), with no user interaction
// required.
//
// th09はth06/07/08と同じ世代のエンジンで、DirectInputのGetDeviceStateが
// 実ポーリング経路であることを実機確認済み(touhou-recorder reports/68の
// FpsMonitorログで起動直後から100Hz超のGetDeviceState呼び出しを確認、th12の
// 教訓通りGetKeyboardState方式ではないことを確かめてからPressKeyに決めた)。
//
// メニュー操作シーケンス(ユーザー提供、touhou-recorder reports/68):
//   Down x2 -> Enter(「Replay」選択、直ちにリプレイ選択画面へ遷移)
//   -> Right x1(ユーザーリプレイタブへ切替) -> Enter(1番目のリプレイ選択)
//   -> Enter(再生確定)
// th11/th12/th20と同じ「ud0000タブ」方式のため、record_th09.py側で
// コピー先ファイル名を常に"th9_ud0000.rpy"に正規化する(GameConfig.canonical_slot)。
// 実行ファイル名はth09.exeだが、リプレイファイル名の接頭辞は"th9_"
// (th09ではなくth9)である点に注意(実機検証で判明)。

#include "autoplay/title_main.h"
#include "present/capture/d3d8_readback.h"
#include "th09_replay_autoplay/stage_start_score.h"

using namespace autoplay;

namespace {

const MenuStep kMenu[] = {
    {.key = Key::kDown, .repeat = 2, .waitMs = 250, .label = "Down x2 (select 'Replay' on main menu)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (confirm 'Replay', enter replay list)"},
    {.key = Key::kRight, .waitMs = 400, .label = "Right (switch to user-replay tab)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (select 1st replay file)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (confirm playback, start replay)"},
};

bool InstallHooks(int stepDiv) {
    th09::InstallStageStartScoreLog();
    return InstallFrameSyncD3D8(stepDiv);
}

const TitleSpec kSpec = {
    .name = "th09",
    .titleWaitMs = 1500,
    .menu = kMenu,
    .installFrameSync = InstallHooks,
    .frameSyncStepDiv = 32,
    // P1のスコアと残機の監視(絶対VAはver1.50a、image base 0x400000。根拠はdocs/titles/th09.md)。
    // スコアと残機は別の構造体にある。
    // - スコア: 0x4a7dacのポインタの先(P1の成績)の+8。表示値の1/10。+4は画面に出ている値で、
    //   +8へ数フレームかけて追いつく。P2は0x4a7de4。
    // - 残機: 0x4a7d94のポインタの先(P1のPlayer)の+0xa8。0.5刻みの残機を2倍した整数(1〜10)。
    // ScoreMonitorConfigが片側ぶんの欄しか持たないので、自分側(P1)だけを監視する。
    .scoreMonitor = {
        .baseRva = 0xa7dac,
        .baseIsPointer = true,
        .scoreOffset = 0x8,
        .scoreWidth = 4,
        .livesBaseRva = 0xa7d94,
        .livesOffset = 0xa8,
        .livesWidth = 4,
    },
};

}  // namespace

DEFINE_TITLE(kSpec)
