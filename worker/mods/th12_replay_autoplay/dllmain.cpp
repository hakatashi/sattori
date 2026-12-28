// th12(東方星蓮船 / Undefined Fantastic Object)の自動再生MOD。
//
// メインメニュー -> Replay -> (ユーザーリプレイタブへ切替) -> (1番目選択) -> (再生確定)
// を自動操作する。**th12は既存2タイトルのどちらとも完全一致しないハイブリッド仕様**である
// 点に注意:
//
// - 入力注入経路はth10と同じ(DirectInput GetDeviceStateが実際に56〜60Hzでポーリング
//   される。FpsMonitorログで確認、touhou-recorder reports/61)。th11用に実装した
//   Win32 GetKeyboardStateフック(PressVKey)は使えない —— 最初にこちらで実装したところ
//   ビルド・注入・「sequence complete」ログ出力までは正常に完了したが、実際には
//   メニュー操作が一切反映されず、リプレイがタイトル画面のアトラクトデモのまま進行
//   しなかった(WaitForHookActiveはGetDeviceState/GetKeyboardStateのどちらかが
//   呼ばれていれば成立してしまうため、この誤りは起動時エラーとして検出できない)。
//   PressKey(DIKスキャンコード経由)に切り替えて解消した。
// - メニュー操作シーケンス自体はth11と同じ(Down x2 -> Enter(Replay) ->
//   Right(ユーザーリプレイタブへ切替) -> Enter(1番目選択) -> Enter(再生確定))。
//   th10にある「PRESS ANY BUTTON表示をEnterで消す」ステップはth12には無い。
//
// この2点を混同して「th10だからth10のシーケンスをそのまま使う」「th11だから
// GetKeyboardStateを使う」と早合点しないこと。

#include "autoplay/title_main.h"
#include "present/capture/d3d9_readback.h"
#include "texture/d3dx_filter.h"

using namespace autoplay;

namespace {

const MenuStep kMenu[] = {
    {.key = Key::kDown, .repeat = 2, .waitMs = 250, .label = "Down x2 (select 'Replay' on main menu)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (confirm 'Replay', enter replay list)"},
    {.key = Key::kRight, .waitMs = 500, .label = "Right (switch to user replay tab)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (select 1st user replay file)"},
    {.key = Key::kReturn, .waitMs = 700, .label = "Enter (confirm playback, start replay)"},
};

const TitleSpec kSpec = {
    .name = "th12",
    .titleWaitMs = 8000,
    .menu = kMenu,
    // D3DXLoadSurfaceFromMemoryの縮小フィルタ補完(文字のジャギー対策、touhou-recorder
    // reports/101・102)。既定で有効(D3DX_AREA_FILTER=0で無効)。
    .textFilter = InstallD3DXFilterHook,
    .installFrameSync = InstallFrameSyncD3D9,
    .frameSyncStepDiv = 1024,
    // リプレイずれ判定用のスコア等サンプリング(Issue #103)。RVAはthprac
    // (thprac_th12.cppの`THAdvOptWnd`内、プラクティスモードパラメータ書き込み
    // コード)から収集した絶対VA(0x4b0c44=score)を、image base(0x400000)を
    // 引いたRVA(0xb0c44)を基点としたオフセットに整理したもの。score(内部値)は
    // 画面表示値の1/10(th07/th08/th10/th11/th20と同じ×10系列)。th10・th11と
    // 同じくポインタ間接参照は不要(固定RVAに直接値が置かれる)。フル尺録画
    // (通常・Extraステージ両方)で記録スコアとの完全一致を実機確認済み
    // (touhou-recorder reports/62)。
    .scoreMonitor = {
        .baseRva = 0xb0c44,
        .scoreOffset = 0x00,
        .scoreWidth = 4,
        .stageOffset = 0x6c,
        .stageWidth = 4,
        .livesOffset = 0x54,
        .livesWidth = 4,
        .grazeOffset = 0x98,
        .grazeWidth = 4,
    },
};

}  // namespace

DEFINE_TITLE(kSpec)
