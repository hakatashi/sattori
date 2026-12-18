#include "monitor/score_monitor.h"
#include "monitor/score_read.h"
#include "core/log.h"
#include "core/log_contract.h"
#include "core/runtime_config.h"
#include <string.h>

namespace autoplay {

namespace {

ScoreMonitorConfig g_config;

// 指定アドレスが実際に読める(コミット済みの)ページかを確認してから読む。
// 想定外バイナリにRVAを指定した場合や、th07/th08のようにポインタが
// まだ初期化されていない(メニュー中等)場合にアクセス違反でゲームごと
// 落とさないための保険。
bool SafeReadRaw(uintptr_t addr, void* out, SIZE_T size) {
    if (!addr) return false;
    MEMORY_BASIC_INFORMATION mbi;
    if (VirtualQuery((LPCVOID)addr, &mbi, sizeof(mbi)) != sizeof(mbi)) return false;
    if (mbi.State != MEM_COMMIT) return false;
    if (mbi.Protect & (PAGE_NOACCESS | PAGE_GUARD)) return false;
    if ((uintptr_t)mbi.BaseAddress + mbi.RegionSize < addr + size) return false;
    memcpy(out, (const void*)addr, size);
    return true;
}

// widthバイトの符号なし整数として読む(スコア用)。
bool ReadUnsigned(uintptr_t addr, uint8_t width, uint64_t* out) {
    uint8_t buf[8];
    if (width == 0 || width > sizeof(buf) || !SafeReadRaw(addr, buf, width)) return false;
    return score_read::DecodeUnsigned(buf, width, out);
}

// widthバイトの符号付き整数(またはfloat)として読む(ステージ/残機/グレイズ用)。
bool ReadSigned(uintptr_t addr, uint8_t width, bool isFloat, int32_t* out) {
    uint8_t buf[8];
    if (width == 0 || width > sizeof(buf) || !SafeReadRaw(addr, buf, width)) return false;
    return score_read::DecodeSigned(buf, width, isFloat, out);
}

// baseIsPointer に従って状態構造体の基点アドレスを解決する。
// ポインタがまだ0(未初期化)の場合はfalseを返す(異常ではなく、
// リプレイ開始前の一時的な状態として扱う)。
bool ResolveBase(uintptr_t moduleBase, uintptr_t* out) {
    uintptr_t addr = moduleBase + g_config.baseRva;
    if (!g_config.baseIsPointer) {
        *out = addr;
        return true;
    }
    uintptr_t ptr = 0;
    if (!SafeReadRaw(addr, &ptr, sizeof(ptr))) return false;
    if (!ptr) return false;
    *out = ptr;
    return true;
}

DWORD WINAPI ScoreMonitorThread(LPVOID) {
    uintptr_t moduleBase = (uintptr_t)GetModuleHandleA(NULL);
    if (!moduleBase) {
        Log("ScoreMonitor: GetModuleHandleA(NULL) failed, monitor disabled");
        return 1;
    }
    Log("ScoreMonitor: started (module_base=0x%08X base_rva=0x%08X base_is_pointer=%d "
        "score_offset=0x%08X score_width=%u alt_score_rva=0x%08X interval=%lums)",
        (unsigned)moduleBase, g_config.baseRva, (int)g_config.baseIsPointer,
        g_config.scoreOffset, (unsigned)g_config.scoreWidth, g_config.altScoreRva,
        (unsigned long)g_config.intervalMs);

    uint64_t lastScore = 0;
    // altScoreRva用: 各候補の前回値と、最後に値が変化した候補(0=本来の場所、1=alt)。
    uint64_t lastPrimaryRaw = 0;
    uint64_t lastAltRaw = 0;
    int activeScoreSource = 0;
    int32_t lastStage = 0;
    int32_t lastLives = 0;
    int32_t lastGraze = 0;
    bool first = true;

    for (;;) {
        uintptr_t base = 0;
        if (ResolveBase(moduleBase, &base)) {
            uint64_t score = 0;
            // scoreWidth==0はスコアRVA未特定のタイトル向け(th09)。スコアを
            // 読まずbaseResolvedのみをゲートにしてstage/lives/grazeだけ監視する。
            bool scoreReadOk = (g_config.scoreWidth == 0)
                ? true
                : ReadUnsigned(base + g_config.scoreOffset, g_config.scoreWidth, &score);
            uint64_t altScore = 0;
            if (scoreReadOk && g_config.altScoreRva && !g_config.baseIsPointer
                && ReadUnsigned(moduleBase + g_config.altScoreRva, g_config.scoreWidth, &altScore)) {
                if (score != lastPrimaryRaw) activeScoreSource = 0;
                if (altScore != lastAltRaw) activeScoreSource = 1;
                lastPrimaryRaw = score;
                lastAltRaw = altScore;
                if (activeScoreSource == 1) score = altScore;
            }
            if (scoreReadOk) {
                int32_t stage = 0, lives = 0, graze = 0;
                ReadSigned(base + g_config.stageOffset, g_config.stageWidth, false, &stage);
                ReadSigned(base + g_config.livesOffset, g_config.livesWidth, g_config.livesIsFloat, &lives);
                ReadSigned(base + g_config.grazeOffset, g_config.grazeWidth, false, &graze);

                if (first || score != lastScore || stage != lastStage
                    || lives != lastLives || graze != lastGraze) {
                    SYSTEMTIME st;
                    GetSystemTime(&st);
                    FILETIME ft;
                    SystemTimeToFileTime(&st, &ft);
                    ULARGE_INTEGER ui;
                    ui.LowPart = ft.dwLowDateTime;
                    ui.HighPart = ft.dwHighDateTime;
                    // FILETIME(100ns単位, 1601年基点) -> Unix epoch ミリ秒
                    unsigned long long epochMs = (ui.QuadPart - 116444736000000000ULL) / 10000ULL;
                    Log(log_contract::kScoreMonitorFmt, (unsigned long long)score, (int)stage,
                        (int)lives, (int)graze, epochMs);
                    lastScore = score;
                    lastStage = stage;
                    lastLives = lives;
                    lastGraze = graze;
                    first = false;
                }
            }
        }
        // baseが未解決/未初期化の場合(th07/th08でリプレイ開始前にポインタが
        // まだnullな場合等)は、静かにリトライを続ける。一度も読めたことが
        // ないまま長時間経過してもスレッド自体は止めない(タイトルによって
        // メニュー操作に要する時間が異なるため、固定タイムアウトを設けると
        // 遅いタイトルで誤って監視を諦めてしまう)。

        Sleep(g_config.intervalMs);
    }
}

} // namespace

void StartScoreMonitorThread(const ScoreMonitorConfig& config) {
    if (!config.baseRva) return;
    g_config = config;
    // 倍速録画(Issue #288)ではゲーム内時間が実時間のN倍で進むため、実時間の間隔を
    // 据え置くとサンプル間隔がゲーム内でN倍に広がる。未クリアのリプレイは最終スコア
    // 到達からメニュー復帰までが短く、本番E2Eでth07(3倍速)・th08(2倍速)の最終スコアを
    // 取りこぼしてデシンクと誤判定した。ゲーム内時間での間隔を等倍と揃えるため1/Nにする。
    const double multiplier = Config().speedHackMultiplier;
    if (multiplier > 1.0) {
        g_config.intervalMs = (DWORD)(config.intervalMs / multiplier);
        if (g_config.intervalMs < 1) g_config.intervalMs = 1;
    } else if (Config().FrameSyncEnabled() && g_config.intervalMs > 20) {
        // フレーム同期は等速の5〜10倍以上で進むため、粗い間隔では終端のスコアを取りこぼす。
        g_config.intervalMs = 20;
    }
    CreateThread(NULL, 0, ScoreMonitorThread, NULL, 0, NULL);
}

} // namespace autoplay
