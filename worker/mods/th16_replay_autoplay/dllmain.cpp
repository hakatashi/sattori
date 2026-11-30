// th16 (東方天空璋 / Hidden Star in Four Seasons, TH16) replay auto-play MOD.
//
// th16.exeに注入し、タイトル画面のロード後に
//   Down x3 -> Enter(Replay) -> Right(ユーザーリプレイタブ) -> Enter(先頭スロット選択) -> Enter(再生)
// を自動で行う。Extraモード未解放のため「Extra Start」はスキップされ、ReplayへはDown x3になる
// (th13・th14と同じ)。入力経路(PressKey=DIKか、PressVKey=GetKeyboardStateか)は
// 実機で確かめること(worker/docs/titles/th16.md)。
//
// cfg/リプレイは%APPDATA%/ShanghaiAlice/th16/から読まれる。呼び出し側(record_th16.py)は
// 投入リプレイを"th16_ud0000.rpy"へ正規化すること(ユーザーリプレイタブの先頭スロット)。

#include "autoplay/title_main.h"
#include "clock/fps_display.h"
#include "present/capture/d3d9_readback.h"
#include "present/limiter.h"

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
    .name = "th16",
    // 起動直後はロード中画面がタイトル画面と誤認されうるので10秒待つ(th15・th20と同じ。
    // フレーム同期は11.5秒)。この区間は配信版でカットされる(`recording/cut.py`)ので、
    // 長くても動画には残らない。
    .titleWaitMs = 10000,
    .titleWaitMsFrameSync = 11500,
    .menu = kMenu,
    .installFrameSync = InstallFrameSyncD3D9,
    .frameSyncStepDiv = 1024,
    // D3D9 Presentフックでフレームレートを60fpsに制限する(th15と同じ)。
    .installLimiter = InstallFpsLimiterHook,
    // 低速・倍速録画でfps表示が実測のままになる問題の補正(th14・th15と同じ構造、touhou-recorder
    // reports/93・103)。fpsの更新(0x262f0)が時刻取得関数(0x5b130、double秒を返す)を呼ぶ経路
    // (戻り先0x26300)だけを偽装する。0x5b130は30か所から呼ばれる(フレームペーシング等と共有)ので、
    // QueryPerformanceCounterの戻り先(0x5b17e)だけでは絞り込めない。0x5b130は
    // `push ebx; mov ebx, esp; ... push ebp; mov ebp, esp`で戻り先を[ebp+4]に置く形なので、
    // 保存EBPの+4から戻り先を読む方式が使える。等倍・フレーム同期では倍率1.0となり無効。
    .realtimeExtra = [] { InstallFpsDisplayCorrectionHookViaCaller(0x0005b17e, 0x00026300); },
    // リプレイずれ判定用のスコア等サンプリング(Issue #103)。RVAはthprac(thprac_th16.cpp)の
    // 絶対VAからimage base(0x400000)を引いたもの:
    //   stage: 0x4a5790 (+0x00、1始まり)
    //   score: 0x4a57b0 (+0x20、内部値=表示値の1/10)
    //   graze: 0x4a57c0 (+0x30)
    //   lives: 0x4a57f4 (+0x64)
    .scoreMonitor = {
        .baseRva = 0xa5790,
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
