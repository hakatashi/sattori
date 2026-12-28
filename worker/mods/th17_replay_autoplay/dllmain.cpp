// th17 (東方鬼形獣 / Wily Beast and Weakest Creature, TH17) replay auto-play MOD.
//
// th17に注入し、タイトル画面のロード後に
//   Down x3 -> Enter(Replay) -> Right(ユーザーリプレイタブ) -> Enter(先頭スロット選択) -> Enter(再生)
// を自動で行う。Extraモード未解放のため「Extra Start」はスキップされ、ReplayへはDown x3になる
// (th13〜th16と同じ)。入力経路もth13〜th16と同じPressKey(DIK)。注入先はスコアのカンスト解除版
// (th17_score_uncap.exe。worker/docs/titles/th17.md)。
//
// cfg/リプレイは%APPDATA%/ShanghaiAlice/th17/から読まれる。呼び出し側(record_th17.py)は
// 投入リプレイを"th17_ud0000.rpy"へ正規化すること(ユーザーリプレイタブの先頭スロット)。

#include "autoplay/title_main.h"
#include "present/capture/d3d9_readback.h"

using namespace autoplay;

namespace {

const MenuStep kMenu[] = {
    {.key = Key::kDown, .repeat = 3, .waitMs = 250, .label = "Down x3 (select 'Replay' on main menu)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (confirm 'Replay', enter replay list)"},
    {.key = Key::kRight, .waitMs = 500, .label = "Right (switch to user replay tab)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (select 1st user replay file)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (confirm playback, start replay from Stage 1)"},
};

const TitleSpec kSpec = {
    .name = "th17",
    // 起動直後はロード中画面がタイトル画面と誤認されうるので11.5秒待つ(th15・th16と同じ)。
    // この区間は配信版でカットされる(`recording/cut.py`)ので、
    // 長くても動画には残らない。
    .titleWaitMs = 11500,
    .menu = kMenu,
    .installFrameSync = InstallFrameSyncD3D9,
    .frameSyncStepDiv = 1024,
    // リプレイずれ判定用のスコア等サンプリング(Issue #103)。RVAはthprac(thprac_th17.cpp)の
    // 絶対VAからimage base(0x400000)を引いたもの:
    //   stage: 0x4b59dc (+0x00、1始まり)
    //   score: 0x4b59fc (+0x20、内部値=表示値の1/10)
    //   graze: 0x4b5a0c (+0x30)
    //   lives: 0x4b5a40 (+0x64)
    .scoreMonitor = {
        .baseRva = 0xb59dc,
        .scoreOffset = 0x20,
        .scoreWidth = 4,
        .stageOffset = 0x00,
        .stageWidth = 4,
        .livesOffset = 0x64,
        .livesWidth = 4,
        .grazeOffset = 0x30,
        .grazeWidth = 4,
    },
};

}  // namespace

DEFINE_TITLE(kSpec)
