#include "core/runtime_config.h"
#include "core/log.h"

namespace autoplay {

namespace {
RuntimeConfig g_config;
volatile LONG g_loaded = 0;
}  // namespace

const RuntimeConfig& Config() {
    // DllMain(ローダーロック下・単一スレッド)の InitRuntimeConfig() で読み終えている前提。
    // 読む前に呼ばれた場合の保険として、ここでも読む(値は同じなので競合しても害はない)。
    if (!g_loaded) {
        g_config = ParseRuntimeConfig(getenv);
        InterlockedExchange(&g_loaded, 1);
    }
    return g_config;
}

void InitRuntimeConfig() {
    const RuntimeConfig& c = Config();
    Log("RuntimeConfig: D3D11_DECODE_BC7=%d D3DX_AREA_FILTER=%s", (int)c.d3d11DecodeBc7,
        c.d3dxAreaFilterDisabled ? "0" : "(default)");
    if (c.FrameSyncEnabled()) {
        Log("RuntimeConfig(FrameSync): pipe=%s stop=%s audio=%s step_div=%d skip_present=%d "
            "pipeline=%d throttle_while_threads=%d thread_max_ms=%lu refill_wait_ms=%lu",
            c.frameSyncPipe, c.frameSyncStop[0] ? c.frameSyncStop : "(none)",
            c.frameSyncAudio[0] ? c.frameSyncAudio : "(none)", c.frameSyncStepDiv,
            (int)c.frameSyncSkipPresent, (int)c.frameSyncPipeline,
            (int)c.frameSyncThrottleWhileThreads, c.frameSyncThreadMaxMs,
            c.frameSyncAudioRefillWaitMs);
    }
}

}  // namespace autoplay
