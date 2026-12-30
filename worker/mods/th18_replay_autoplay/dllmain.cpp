// th18 (東方虹龍洞 / Unconnected Marketeers, TH18) replay auto-play MOD.
//
// th18に注入し、タイトル画面のロード後に
//   Down x3 -> Enter(Replay) -> Right(ユーザーリプレイタブ) -> Enter(先頭スロット選択) -> Enter(再生)
// を自動で行う。Extraモード未解放のため「Extra Start」はスキップされ、ReplayへはDown x3になる
// (th13〜th17と同じ)。入力経路はth13〜th17のDIKではなく、th11・th20と同じPressVKey
// (GetKeyboardState)。注入先はスコアのカンスト解除版
// (th18_score_uncap.exe。worker/docs/titles/th18.md)。
//
// cfg/リプレイは%APPDATA%/ShanghaiAlice/th18/から読まれる。呼び出し側(record_th18.py)は
// 投入リプレイを"th18_ud0000.rpy"へ正規化すること(ユーザーリプレイタブの先頭スロット)。

#include "autoplay/title_main.h"
#include "present/capture/d3d9_readback.h"
#include "th18_replay_autoplay/replay_clear_bonus.h"

using namespace autoplay;

namespace {

const MenuStep kMenu[] = {
    {.key = Key::kDown, .repeat = 3, .waitMs = 250, .label = "Down x3 (select 'Replay' on main menu)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (confirm 'Replay', enter replay list)"},
    {.key = Key::kRight, .waitMs = 500, .label = "Right (switch to user replay tab)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (select 1st user replay file)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (confirm playback, start replay from Stage 1)"},
};

bool InstallHooks(int stepDiv) {
    th18::InstallReplayClearBonus();
    return InstallFrameSyncD3D9(stepDiv);
}

const TitleSpec kSpec = {
    .name = "th18",
    // GetDeviceStateは一度も呼ばれず、GetKeyboardStateで入力を読む(th11・th20と同じ。実機で確認)。
    .input = InputPath::kKeyboardState,
    // 起動直後はロード中画面がタイトル画面と誤認されうるので11.5秒待つ(th15〜th17と同じ)。
    // この区間は配信版でカットされる(`recording/cut.py`)ので、
    // 長くても動画には残らない。
    .titleWaitMs = 11500,
    .menu = kMenu,
    .installFrameSync = InstallHooks,
    .frameSyncStepDiv = 1024,
    // リプレイずれ判定用のスコア等サンプリング(Issue #103)。RVAはthprac(thprac_th18.cpp)の
    // 絶対VAからimage base(0x400000)を引いたもの(grazeはthpracに無く、th18.exeの加算処理0x45e179から特定した):
    //   stage: 0x4cccdc (+0x00、1始まり)
    //   score: 0x4cccfc (+0x20、内部値=表示値の1/10)
    //   graze: 0x4ccd0c (+0x30)
    //   lives: 0x4ccd48 (+0x6c。th17までの+0x64とは違う)
    .scoreMonitor = {
        .baseRva = 0xcccdc,
        .scoreOffset = 0x20,
        .scoreWidth = 4,
        .stageOffset = 0x00,
        .stageWidth = 4,
        .livesOffset = 0x6c,
        .livesWidth = 4,
        .grazeOffset = 0x30,
        .grazeWidth = 4,
    },
};

}  // namespace

DEFINE_TITLE(kSpec)
